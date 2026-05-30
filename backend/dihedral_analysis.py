import numpy as np
import os
import json
import time
import hashlib
import threading
import logging
import re
from typing import Tuple, List, Dict, Optional, Union
from dataclasses import dataclass, field
from functools import lru_cache

try:
    import MDAnalysis as mda
    from MDAnalysis.analysis.dihedrals import Ramachandran
    MDANALYSIS_AVAILABLE = True
except ImportError:
    MDANALYSIS_AVAILABLE = False
    print("Warning: MDAnalysis not installed. Real trajectory files will not be supported.")
    print("         Sample data mode is still available.")

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


@dataclass
class CacheMetadata:
    trajectory_hash: str
    n_frames: int
    n_residues: int
    file_size: int
    mtime: float
    created_at: float = field(default_factory=time.time)
    step: int = 1


class DihedralCache:
    def __init__(self, cache_dir: str = "cache"):
        self.cache_dir = cache_dir
        os.makedirs(cache_dir, exist_ok=True)
        self._memory_cache: Dict[str, Tuple[np.ndarray, np.ndarray, List[str]]] = {}
        self._cache_lock = threading.Lock()
        self._precompute_thread: Optional[threading.Thread] = None
        self._precompute_progress: float = 0.0
        self._is_precomputing: bool = False

    def _get_cache_key(self, trajectory_file: str, step: int) -> str:
        stat = os.stat(trajectory_file)
        hash_input = f"{trajectory_file}:{stat.st_size}:{stat.st_mtime}:{step}"
        return hashlib.md5(hash_input.encode()).hexdigest()

    def _get_cache_paths(self, cache_key: str) -> Tuple[str, str, str]:
        phi_path = os.path.join(self.cache_dir, f"{cache_key}_phi.npy")
        psi_path = os.path.join(self.cache_dir, f"{cache_key}_psi.npy")
        meta_path = os.path.join(self.cache_dir, f"{cache_key}_meta.json")
        return phi_path, psi_path, meta_path

    def save(self, cache_key: str, phi: np.ndarray, psi: np.ndarray, 
             residues: List[str], metadata: CacheMetadata) -> None:
        with self._cache_lock:
            self._memory_cache[cache_key] = (phi, psi, residues)
            
        phi_path, psi_path, meta_path = self._get_cache_paths(cache_key)
        
        np.save(phi_path, phi)
        np.save(psi_path, psi)
        
        with open(meta_path, 'w') as f:
            json.dump({
                'trajectory_hash': metadata.trajectory_hash,
                'n_frames': metadata.n_frames,
                'n_residues': metadata.n_residues,
                'file_size': metadata.file_size,
                'mtime': metadata.mtime,
                'created_at': metadata.created_at,
                'step': metadata.step,
                'residues': residues
            }, f, indent=2)
        
        logger.info(f"Cache saved: {cache_key}, shape: {phi.shape}")

    def load(self, cache_key: str) -> Optional[Tuple[np.ndarray, np.ndarray, List[str]]]:
        with self._cache_lock:
            if cache_key in self._memory_cache:
                logger.info(f"Memory cache hit: {cache_key}")
                return self._memory_cache[cache_key]
        
        phi_path, psi_path, meta_path = self._get_cache_paths(cache_key)
        
        if os.path.exists(phi_path) and os.path.exists(psi_path) and os.path.exists(meta_path):
            try:
                phi = np.load(phi_path)
                psi = np.load(psi_path)
                
                with open(meta_path, 'r') as f:
                    meta = json.load(f)
                residues = meta.get('residues', [])
                
                with self._cache_lock:
                    self._memory_cache[cache_key] = (phi, psi, residues)
                
                logger.info(f"Disk cache hit: {cache_key}, shape: {phi.shape}")
                return phi, psi, residues
            except Exception as e:
                logger.warning(f"Failed to load cache: {e}")
                return None
        
        return None

    def is_valid(self, cache_key: str, trajectory_file: str, step: int) -> bool:
        _, _, meta_path = self._get_cache_paths(cache_key)
        
        if not os.path.exists(meta_path):
            return False
        
        try:
            with open(meta_path, 'r') as f:
                meta = json.load(f)
            
            stat = os.stat(trajectory_file)
            
            return (meta['file_size'] == stat.st_size and 
                    abs(meta['mtime'] - stat.st_mtime) < 1.0 and
                    meta['step'] == step)
        except Exception:
            return False

    def start_precompute(self, compute_func, *args, **kwargs) -> None:
        if self._is_precomputing:
            return
        
        self._is_precomputing = True
        self._precompute_progress = 0.0
        
        def precompute_worker():
            try:
                compute_func(*args, **kwargs)
            except Exception as e:
                logger.error(f"Precompute failed: {e}")
            finally:
                self._is_precomputing = False
                self._precompute_progress = 1.0
        
        self._precompute_thread = threading.Thread(target=precompute_worker, daemon=True)
        self._precompute_thread.start()
        logger.info("Precompute thread started")

    def get_progress(self) -> float:
        return self._precompute_progress

    def set_progress(self, value: float) -> None:
        self._precompute_progress = max(0.0, min(1.0, value))

    def is_precomputing(self) -> bool:
        return self._is_precomputing


class OptimizedDihedralAnalyzer:
    def __init__(self, topology_file: str, trajectory_file: str, 
                 cache_dir: str = "cache", precompute: bool = True):
        self.topology_file = topology_file
        self.trajectory_file = trajectory_file
        self.cache = DihedralCache(cache_dir)
        self.universe = None
        self._phi_angles = None
        self._psi_angles = None
        self._residues = None
        self.n_frames = 0
        self.n_residues = 0
        self._frame_indices = None
        self._step = 1
        self._cache_key = None
        self._residue_atom_groups = None
        
        if precompute and os.path.exists(trajectory_file):
            self._initialize_async()

    def _compute_file_hash(self) -> str:
        stat = os.stat(self.trajectory_file)
        hash_input = f"{self.trajectory_file}:{stat.st_size}:{stat.st_mtime}"
        return hashlib.md5(hash_input.encode()).hexdigest()

    def _initialize_async(self) -> None:
        def init_worker():
            try:
                self.load_trajectory()
                self._prepare_residue_selections()
                self._cache_key = self.cache._get_cache_key(self.trajectory_file, self._step)
                
                if self.cache.is_valid(self._cache_key, self.trajectory_file, self._step):
                    cached = self.cache.load(self._cache_key)
                    if cached:
                        self._phi_angles, self._psi_angles, self._residues = cached
                        self.n_frames = self._phi_angles.shape[0]
                        logger.info("Loaded from cache successfully")
                        return
                
                self._precompute_all_dihedrals()
            except Exception as e:
                logger.error(f"Async initialization failed: {e}")
        
        thread = threading.Thread(target=init_worker, daemon=True)
        thread.start()

    def load_trajectory(self) -> None:
        if not MDANALYSIS_AVAILABLE:
            raise ImportError("MDAnalysis is required to load real trajectory files.")
            
        if not os.path.exists(self.topology_file):
            raise FileNotFoundError(f"Topology file not found: {self.topology_file}")
        if not os.path.exists(self.trajectory_file):
            raise FileNotFoundError(f"Trajectory file not found: {self.trajectory_file}")
            
        logger.info(f"Loading trajectory: {os.path.basename(self.trajectory_file)}")
        start_time = time.time()
        
        self.universe = mda.Universe(
            self.topology_file, 
            self.trajectory_file,
            in_memory=False,
            continuous=True
        )
        
        traj = self.universe.trajectory
        if hasattr(traj, 'dcd') and hasattr(traj.dcd, 'filehandle'):
            pass
        
        self.n_frames = len(traj)
        protein = self.universe.select_atoms("protein")
        self.n_residues = len(protein.residues)
        
        load_time = time.time() - start_time
        logger.info(f"Loaded trajectory: {self.n_frames} frames, {self.n_residues} residues in {load_time:.2f}s")
        
    def _prepare_residue_selections(self) -> None:
        if self.universe is None:
            self.load_trajectory()
            
        protein = self.universe.select_atoms("protein")
        residues = protein.residues[1:-1]
        self._residues = [f"{res.resname}{res.resid}" for res in residues]
        
        logger.info("Preparing atom groups for dihedral calculations...")
        self._residue_atom_groups = []
        for res in residues:
            phi_ag = res.phi_selection()
            psi_ag = res.psi_selection()
            self._residue_atom_groups.append((phi_ag, psi_ag))
        
        logger.info(f"Prepared {len(self._residue_atom_groups)} residue atom groups")

    def _precompute_all_dihedrals(self, step: int = 1) -> None:
        if self.universe is None:
            self.load_trajectory()
        if self._residue_atom_groups is None:
            self._prepare_residue_selections()
            
        self._step = step
        self._cache_key = self.cache._get_cache_key(self.trajectory_file, step)
        
        cached = self.cache.load(self._cache_key)
        if cached:
            self._phi_angles, self._psi_angles, self._residues = cached
            self.n_frames = self._phi_angles.shape[0]
            logger.info("Using cached dihedral data")
            return
        
        logger.info(f"Precomputing dihedrals with step={step}...")
        start_time = time.time()
        
        n_calc_frames = len(range(0, self.n_frames, step))
        n_calc_residues = len(self._residue_atom_groups)
        
        self._phi_angles = np.zeros((n_calc_frames, n_calc_residues), dtype=np.float32)
        self._psi_angles = np.zeros((n_calc_frames, n_calc_residues), dtype=np.float32)
        self._frame_indices = list(range(0, self.n_frames, step))
        
        traj = self.universe.trajectory
        total_frames = n_calc_frames
        
        for idx, frame_num in enumerate(range(0, self.n_frames, step)):
            if idx % 100 == 0:
                progress = (idx + 1) / total_frames
                self.cache.set_progress(progress)
                elapsed = time.time() - start_time
                eta = (elapsed / max(progress, 1e-6)) * (1 - progress)
                logger.info(f"Progress: {progress*100:.1f}% ({idx}/{total_frames}), ETA: {eta:.0f}s")
            
            ts = traj[frame_num]
            
            phi_vals = []
            psi_vals = []
            for phi_ag, psi_ag in self._residue_atom_groups:
                if phi_ag is not None:
                    phi = mda.lib.distances.calc_dihedrals(
                        phi_ag[0].positions, phi_ag[1].positions,
                        phi_ag[2].positions, phi_ag[3].positions
                    )[0]
                    phi_vals.append(np.degrees(phi))
                else:
                    phi_vals.append(np.nan)
                
                if psi_ag is not None:
                    psi = mda.lib.distances.calc_dihedrals(
                        psi_ag[0].positions, psi_ag[1].positions,
                        psi_ag[2].positions, psi_ag[3].positions
                    )[0]
                    psi_vals.append(np.degrees(psi))
                else:
                    psi_vals.append(np.nan)
            
            self._phi_angles[idx] = phi_vals
            self._psi_angles[idx] = psi_vals
        
        self.cache.set_progress(1.0)
        
        stat = os.stat(self.trajectory_file)
        metadata = CacheMetadata(
            trajectory_hash=self._compute_file_hash(),
            n_frames=n_calc_frames,
            n_residues=n_calc_residues,
            file_size=stat.st_size,
            mtime=stat.st_mtime,
            step=step
        )
        
        self.cache.save(self._cache_key, self._phi_angles, self._psi_angles, 
                       self._residues, metadata)
        
        total_time = time.time() - start_time
        logger.info(f"Precomputation complete: {total_time:.2f}s, "
                   f"{n_calc_frames} frames × {n_calc_residues} residues")

    def ensure_data_loaded(self, step: int = 1) -> None:
        if self._phi_angles is not None and self._psi_angles is not None:
            if self._step == step:
                return
        
        if self.cache.is_precomputing():
            while self.cache.is_precomputing():
                time.sleep(0.1)
            if self._phi_angles is not None and self._psi_angles is not None:
                return
        
        if self.universe is None:
            self.load_trajectory()
            self._prepare_residue_selections()
        
        self._precompute_all_dihedrals(step=step)

    def get_frame_data(self, frame_idx: int, step: int = 1) -> Dict:
        start_time = time.time()
        self.ensure_data_loaded(step=step)
        
        if self._frame_indices is not None:
            actual_idx = self._frame_indices.index(frame_idx) if frame_idx in self._frame_indices else frame_idx
        else:
            actual_idx = frame_idx
        
        if actual_idx >= self._phi_angles.shape[0]:
            actual_idx = self._phi_angles.shape[0] - 1
        
        phi = self._phi_angles[actual_idx]
        psi = self._psi_angles[actual_idx]
        
        mask = ~(np.isnan(phi) | np.isnan(psi))
        valid_indices = np.where(mask)[0]
        
        points = [{
            "phi": float(phi[i]),
            "psi": float(psi[i]),
            "residue": self._residues[i]
        } for i in valid_indices]
        
        elapsed = time.time() - start_time
        if elapsed > 0.1:
            logger.warning(f"Slow frame data request: {elapsed*1000:.1f}ms for frame {frame_idx}")
        
        return {
            "frame": frame_idx,
            "points": points,
            "n_residues": len(points),
            "cache_hit": True,
            "response_time_ms": elapsed * 1000
        }

    def get_batch_data(self, start_frame: int, end_frame: int, step: int = 1) -> Dict:
        start_time = time.time()
        self.ensure_data_loaded(step=step)
        
        if self._frame_indices is not None:
            start_idx = next((i for i, f in enumerate(self._frame_indices) if f >= start_frame), 0)
            end_idx = next((i for i, f in enumerate(self._frame_indices) if f >= end_frame), len(self._frame_indices))
        else:
            start_idx = max(0, start_frame)
            end_idx = min(self._phi_angles.shape[0], end_frame)
        
        frames_data = []
        for idx in range(start_idx, end_idx):
            phi = self._phi_angles[idx]
            psi = self._psi_angles[idx]
            
            mask = ~(np.isnan(phi) | np.isnan(psi))
            valid_indices = np.where(mask)[0]
            
            points = [{
                "phi": float(phi[i]),
                "psi": float(psi[i]),
                "residue": self._residues[i]
            } for i in valid_indices]
            
            frame_num = self._frame_indices[idx] if self._frame_indices else idx
            frames_data.append({
                "frame": frame_num,
                "points": points
            })
        
        elapsed = time.time() - start_time
        return {
            "n_frames": len(frames_data),
            "n_residues": self.n_residues,
            "frames": frames_data,
            "start": start_frame,
            "end": end_frame,
            "response_time_ms": elapsed * 1000
        }

    def get_trajectory_info(self) -> Dict:
        if self.universe is None:
            self.load_trajectory()
        
        return {
            "n_frames": self.n_frames,
            "n_residues": self.n_residues,
            "topology_file": os.path.basename(self.topology_file),
            "trajectory_file": os.path.basename(self.trajectory_file),
            "residues": self._residues,
            "cache_loaded": self._phi_angles is not None,
            "precompute_progress": self.cache.get_progress(),
            "is_precomputing": self.cache.is_precomputing()
        }

    def get_all_data(self, step: int = 1) -> Dict:
        self.ensure_data_loaded(step=step)
        return self.get_batch_data(0, self.n_frames, step=step)

    def get_precompute_status(self) -> Dict:
        return {
            "is_precomputing": self.cache.is_precomputing(),
            "progress": self.cache.get_progress(),
            "cache_loaded": self._phi_angles is not None,
            "cached_frames": self._phi_angles.shape[0] if self._phi_angles is not None else 0
        }


class DihedralAnalyzer:
    def __init__(self, topology_file: str, trajectory_file: str):
        self._analyzer = OptimizedDihedralAnalyzer(
            topology_file, 
            trajectory_file,
            precompute=False
        )
        
    def load_trajectory(self) -> None:
        self._analyzer.load_trajectory()
        
    def calculate_dihedrals(self, start_frame: int = 0, end_frame: int = None, 
                           step: int = 1) -> Tuple[np.ndarray, np.ndarray]:
        self._analyzer.ensure_data_loaded(step=step)
        return self._analyzer._phi_angles, self._analyzer._psi_angles
    
    def get_frame_data(self, frame_idx: int) -> Dict:
        return self._analyzer.get_frame_data(frame_idx)
    
    def get_trajectory_info(self) -> Dict:
        return self._analyzer.get_trajectory_info()
    
    def get_all_data(self, step: int = 1) -> Dict:
        return self._analyzer.get_all_data(step=step)
    
    def save_to_json(self, output_file: str, step: int = 1) -> None:
        data = self.get_all_data(step=step)
        with open(output_file, 'w') as f:
            json.dump(data, f, indent=2)
        print(f"Data saved to {output_file}")


def generate_sample_data(n_frames: int = 200, n_residues: int = 60) -> Dict:
    frames_data = []
    
    for frame in range(n_frames):
        t = frame / n_frames
        
        points = []
        for res in range(n_residues):
            if t < 0.3:
                phi = np.random.uniform(-180, 180)
                psi = np.random.uniform(-180, 180)
            elif t < 0.7:
                progress = (t - 0.3) / 0.4
                if res % 2 == 0:
                    phi = np.random.normal(-135, 20) * progress + np.random.uniform(-180, 180) * (1 - progress)
                    psi = np.random.normal(135, 20) * progress + np.random.uniform(-180, 180) * (1 - progress)
                else:
                    phi = np.random.normal(-60, 15) * progress + np.random.uniform(-180, 180) * (1 - progress)
                    psi = np.random.normal(-45, 15) * progress + np.random.uniform(-180, 180) * (1 - progress)
            else:
                if res % 2 == 0:
                    phi = np.random.normal(-135, 15)
                    psi = np.random.normal(135, 15)
                else:
                    phi = np.random.normal(-60, 10)
                    psi = np.random.normal(-45, 10)
                    
            points.append({
                "phi": float(phi),
                "psi": float(psi),
                "residue": f"ALA{res+1}"
            })
            
        frames_data.append({
            "frame": frame,
            "points": points
        })
        
    return {
        "n_frames": n_frames,
        "n_residues": n_residues,
        "frames": frames_data,
        "is_sample": True
    }


def parse_residue_id(residue_str: str) -> Tuple[str, int]:
    match = re.match(r'([A-Za-z]+)(\d+)', residue_str)
    if match:
        return match.group(1), int(match.group(2))
    return '', 0


ALLOWED_REGIONS = [
    {'name': 'β-sheet', 'phi': [-160, -40], 'psi': [40, 180]},
    {'name': 'Right α-helix', 'phi': [-160, -40], 'psi': [-80, 0]},
    {'name': 'Left α-helix', 'phi': [0, 100], 'psi': [0, 100]},
    {'name': 'PPII helix', 'phi': [-100, -40], 'psi': [100, 180]}
]


def is_in_allowed_region(phi: float, psi: float) -> bool:
    for region in ALLOWED_REGIONS:
        phi_in = region['phi'][0] <= phi <= region['phi'][1]
        psi_in = region['psi'][0] <= psi <= region['psi'][1]
        if phi_in and psi_in:
            return True
    return False


def get_outlier_residues(frame_data: List[Dict]) -> List[Dict]:
    outliers = []
    for point in frame_data:
        if not is_in_allowed_region(point['phi'], point['psi']):
            outliers.append(point)
    return outliers


def generate_sample_pdb(n_residues: int = 60, frame_idx: int = 0) -> str:
    lines = []
    lines.append("HEADER    PROTEIN                                 01-JAN-2025   MODEL")
    lines.append(f"TITLE     Sample Protein Conformation - Frame {frame_idx}")
    lines.append("COMPND    MOL_ID: 1;")
    lines.append("COMPND   2 MOLECULE: POLYALANINE CHAIN;")
    lines.append("COMPND   3 CHAIN: A;")
    lines.append("SOURCE    MOL_ID: 1;")
    lines.append("SOURCE   2 ORGANISM_SCIENTIFIC: SYNTHETIC;")
    lines.append("ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N")
    lines.append("ATOM      2  CA  ALA A   1      11.450  10.000  10.000  1.00 20.00           C")
    lines.append("ATOM      3  C   ALA A   1      12.000  11.250  10.500  1.00 20.00           C")
    lines.append("ATOM      4  O   ALA A   1      11.300  12.150  11.000  1.00 20.00           O")
    lines.append("ATOM      5  CB  ALA A   1      11.850   9.500   8.800  1.00 20.00           C")
    
    atom_idx = 6
    for res in range(2, n_residues + 1):
        t = frame_idx / 200.0
        helix_offset = np.sin(res * 0.5 + t * 6.28) * 3.0
        x = 12.0 + (res - 1) * 3.0 + helix_offset
        y = 11.25 + np.cos(res * 0.3) * 2.0
        z = 10.5 + np.sin(res * 0.7 + t) * 2.0
        
        lines.append(f"ATOM  {atom_idx:5d}  N   ALA A {res:4d}     {x:6.3f} {y:6.3f} {z:6.3f}  1.00 20.00           N")
        atom_idx += 1
        lines.append(f"ATOM  {atom_idx:5d}  CA  ALA A {res:4d}     {x+1.45:6.3f} {y:6.3f} {z:6.3f}  1.00 20.00           C")
        atom_idx += 1
        lines.append(f"ATOM  {atom_idx:5d}  C   ALA A {res:4d}     {x+2.00:6.3f} {y+1.25:6.3f} {z+0.5:6.3f}  1.00 20.00           C")
        atom_idx += 1
        lines.append(f"ATOM  {atom_idx:5d}  O   ALA A {res:4d}     {x+1.30:6.3f} {y+2.15:6.3f} {z+1.0:6.3f}  1.00 20.00           O")
        atom_idx += 1
        lines.append(f"ATOM  {atom_idx:5d}  CB  ALA A {res:4d}     {x+1.85:6.3f} {y-0.50:6.3f} {z-1.2:6.3f}  1.00 20.00           C")
        atom_idx += 1
    
    lines.append(f"TER   {atom_idx:5d}      ALA A {n_residues:4d}")
    lines.append("END")
    lines.append("")
    
    return '\n'.join(lines)


def extract_residue_pdb(pdb_content: str, target_residues: List[str], 
                        neighborhood: int = 5) -> str:
    if not pdb_content or not target_residues:
        return ""
    
    target_nums = set()
    for res_str in target_residues:
        _, num = parse_residue_id(res_str)
        if num > 0:
            for n in range(max(1, num - neighborhood), num + neighborhood + 1):
                target_nums.add(n)
    
    lines = pdb_content.split('\n')
    selected_lines = []
    
    header_complete = False
    for line in lines:
        if line.startswith(('ATOM', 'HETATM', 'TER', 'END')):
            if not header_complete:
                selected_lines.append("REMARK   4 EXTRACTED RESIDUE FRAGMENT")
                selected_lines.append(f"REMARK   4 TARGET RESIDUES: {', '.join(target_residues)}")
                selected_lines.append(f"REMARK   4 NEIGHBORHOOD: {neighborhood} RESIDUES ON EACH SIDE")
                selected_lines.append("REMARK   4 FOR RENDERING IN EXTERNAL SOFTWARE (PyMOL, VMD, Chimera)")
                header_complete = True
            
            if line.startswith(('ATOM', 'HETATM')):
                try:
                    res_num = int(line[22:26].strip())
                    if res_num in target_nums:
                        selected_lines.append(line)
                except (ValueError, IndexError):
                    continue
            elif line.startswith('TER'):
                try:
                    res_num = int(line[22:26].strip())
                    if res_num in target_nums:
                        selected_lines.append(line)
                except (ValueError, IndexError):
                    continue
            elif line.startswith('END'):
                selected_lines.append(line)
        elif not header_complete:
            selected_lines.append(line)
    
    if not any(l.startswith('ATOM') for l in selected_lines):
        selected_lines.append("REMARK   4 NO ATOMS FOUND FOR SPECIFIED RESIDUES")
    
    return '\n'.join(selected_lines)


class OptimizedDihedralAnalyzer:
    def get_residue_pdb(self, residues: List[str], frame_idx: int = 0, 
                        neighborhood: int = 5) -> Dict:
        if self.universe is None:
            self.load_trajectory()
        
        if not MDANALYSIS_AVAILABLE:
            sample_pdb = generate_sample_pdb(self.n_residues, frame_idx)
            extracted = extract_residue_pdb(sample_pdb, residues, neighborhood)
            return {
                'pdb_content': extracted,
                'residues': residues,
                'neighborhood': neighborhood,
                'frame': frame_idx,
                'is_sample': True,
                'n_atoms': extracted.count('\nATOM ')
            }
        
        try:
            target_nums = set()
            for res_str in residues:
                _, num = parse_residue_id(res_str)
                if num > 0:
                    for n in range(max(1, num - neighborhood), num + neighborhood + 1):
                        target_nums.add(n)
            
            traj = self.universe.trajectory
            if frame_idx < len(traj):
                traj[frame_idx]
            
            res_selection = 'resid ' + ' or resid '.join(str(n) for n in sorted(target_nums))
            selected = self.universe.select_atoms(res_selection)
            
            import tempfile
            pdb_path = tempfile.mktemp(suffix='.pdb')
            selected.write(pdb_path)
            
            with open(pdb_path, 'r') as f:
                pdb_content = f.read()
            
            os.unlink(pdb_path)
            
            remark_lines = [
                "REMARK   4 EXTRACTED RESIDUE FRAGMENT",
                f"REMARK   4 TARGET RESIDUES: {', '.join(residues)}",
                f"REMARK   4 NEIGHBORHOOD: {neighborhood} RESIDUES ON EACH SIDE",
                f"REMARK   4 FRAME: {frame_idx}",
                "REMARK   4 FOR RENDERING IN EXTERNAL SOFTWARE (PyMOL, VMD, Chimera)"
            ]
            
            lines = pdb_content.split('\n')
            result_lines = remark_lines + lines
            
            return {
                'pdb_content': '\n'.join(result_lines),
                'residues': residues,
                'neighborhood': neighborhood,
                'frame': frame_idx,
                'is_sample': False,
                'n_atoms': len(selected.atoms)
            }
            
        except Exception as e:
            logger.error(f"Failed to extract residue PDB: {e}")
            sample_pdb = generate_sample_pdb(self.n_residues, frame_idx)
            extracted = extract_residue_pdb(sample_pdb, residues, neighborhood)
            return {
                'pdb_content': extracted,
                'residues': residues,
                'neighborhood': neighborhood,
                'frame': frame_idx,
                'is_sample': True,
                'n_atoms': extracted.count('\nATOM '),
                'error': str(e)
            }
    
    def get_outliers(self, frame_idx: int, step: int = 1) -> Dict:
        self.ensure_data_loaded(step=step)
        
        if self._frame_indices is not None:
            actual_idx = self._frame_indices.index(frame_idx) if frame_idx in self._frame_indices else frame_idx
        else:
            actual_idx = frame_idx
        
        if actual_idx >= self._phi_angles.shape[0]:
            actual_idx = self._phi_angles.shape[0] - 1
        
        phi = self._phi_angles[actual_idx]
        psi = self._psi_angles[actual_idx]
        
        outliers = []
        for i, (p, ps) in enumerate(zip(phi, psi)):
            if not np.isnan(p) and not np.isnan(ps) and not is_in_allowed_region(p, ps):
                outliers.append({
                    'residue': self._residues[i],
                    'phi': float(p),
                    'psi': float(ps)
                })
        
        return {
            'frame': frame_idx,
            'outliers': outliers,
            'n_outliers': len(outliers),
            'n_residues': len(self._residues)
        }
