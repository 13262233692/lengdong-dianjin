from flask import Flask, jsonify, request
from flask_cors import CORS
import os
import time
import threading
from collections import defaultdict
from dihedral_analysis import (
    OptimizedDihedralAnalyzer, 
    generate_sample_data, 
    generate_sample_pdb, 
    extract_residue_pdb, 
    get_outlier_residues,
    is_in_allowed_region
)
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Flask(__name__)
CORS(app, resources={r"/api/*": {"origins": "*"}})

DATA_DIR = os.path.join(os.path.dirname(__file__), 'data')
CACHE_DIR = os.path.join(os.path.dirname(__file__), 'cache')
os.makedirs(DATA_DIR, exist_ok=True)
os.makedirs(CACHE_DIR, exist_ok=True)

analyzer = None
sample_data_cache = None

_pending_requests = defaultdict(list)
_request_lock = threading.Lock()
_response_cache = {}


class RequestBatcher:
    def __init__(self, batch_window_ms=50):
        self.batch_window = batch_window_ms / 1000.0
        self.pending_frames = []
        self.lock = threading.Lock()
        self.last_request_time = 0
        self.batch_timer = None
    
    def add_request(self, frame_idx, callback):
        with self.lock:
            self.pending_frames.append((frame_idx, callback))
            self.last_request_time = time.time()
            
            if self.batch_timer is None:
                self._schedule_batch()
    
    def _schedule_batch(self):
        def process_batch():
            time.sleep(self.batch_window)
            self._process_pending()
        
        self.batch_timer = threading.Thread(target=process_batch, daemon=True)
        self.batch_timer.start()
    
    def _process_pending(self):
        with self.lock:
            if not self.pending_frames:
                self.batch_timer = None
                return
            
            frames = [f for f, _ in self.pending_frames]
            callbacks = [c for _, c in self.pending_frames]
            self.pending_frames = []
            self.batch_timer = None
        
        if len(frames) == 1:
            frame = frames[0]
            try:
                result = _get_frame_data_internal(frame)
                for cb in callbacks:
                    cb(result)
            except Exception as e:
                for cb in callbacks:
                    cb({"error": str(e)})
        else:
            start = min(frames)
            end = max(frames) + 1
            try:
                batch_data = _get_batch_data_internal(start, end)
                frame_map = {f["frame"]: f for f in batch_data["frames"]}
                
                for frame, cb in zip(frames, callbacks):
                    if frame in frame_map:
                        cb({
                            "frame": frame,
                            "points": frame_map[frame]["points"],
                            "n_residues": len(frame_map[frame]["points"]),
                            "cache_hit": True,
                            "batched": True
                        })
                    else:
                        cb({"error": f"Frame {frame} not found"})
            except Exception as e:
                for cb in callbacks:
                    cb({"error": str(e)})


request_batcher = RequestBatcher(batch_window_ms=50)


def _get_frame_data_internal(frame_idx):
    global analyzer, sample_data_cache
    
    use_sample = (analyzer is None)
    
    if use_sample:
        if sample_data_cache is None:
            sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
        if frame_idx >= 0 and frame_idx < len(sample_data_cache["frames"]):
            return sample_data_cache["frames"][frame_idx]
        return {"error": "Frame index out of range"}
    
    return analyzer.get_frame_data(frame_idx)


def _get_batch_data_internal(start, end, step=1):
    global analyzer, sample_data_cache
    
    use_sample = (analyzer is None)
    
    if use_sample:
        if sample_data_cache is None:
            sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
        
        sampled_frames = sample_data_cache["frames"][start:end:step]
        return {
            "n_frames": len(sampled_frames),
            "n_residues": sample_data_cache["n_residues"],
            "frames": sampled_frames,
            "start": start,
            "end": end,
            "is_sample": True
        }
    
    return analyzer.get_batch_data(start, end, step=step)


@app.route('/api/health', methods=['GET'])
def health_check():
    global analyzer
    
    analyzer_status = {}
    if analyzer is not None:
        analyzer_status = analyzer.get_precompute_status()
    
    return jsonify({
        "status": "healthy",
        "message": "Protein Dynamics Analysis API is running",
        "analyzer": analyzer_status,
        "cache_dir": CACHE_DIR
    })


@app.route('/api/precompute/status', methods=['GET'])
def get_precompute_status():
    global analyzer
    
    if analyzer is None:
        return jsonify({
            "is_precomputing": False,
            "progress": 0.0,
            "cache_loaded": False,
            "cached_frames": 0,
            "mode": "sample"
        })
    
    status = analyzer.get_precompute_status()
    status["mode"] = "real"
    return jsonify(status)


@app.route('/api/precompute/start', methods=['POST'])
def start_precompute():
    global analyzer
    
    if analyzer is None:
        return jsonify({"error": "No trajectory loaded"}), 400
    
    try:
        data = request.get_json() or {}
        step = int(data.get('step', 1))
        
        if not analyzer.cache.is_precomputing():
            analyzer.cache.start_precompute(
                analyzer._precompute_all_dihedrals,
                step=step
            )
        
        return jsonify({
            "status": "started",
            "progress": analyzer.cache.get_progress()
        })
    except Exception as e:
        logger.error(f"Failed to start precompute: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/trajectory/info', methods=['GET'])
def get_trajectory_info():
    global analyzer
    topology_file = request.args.get('topology')
    trajectory_file = request.args.get('trajectory')
    use_sample = request.args.get('sample', 'true').lower() == 'true'
    precompute = request.args.get('precompute', 'true').lower() == 'true'
    
    if use_sample:
        global sample_data_cache
        if sample_data_cache is None:
            sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
        return jsonify({
            "n_frames": sample_data_cache["n_frames"],
            "n_residues": sample_data_cache["n_residues"],
            "is_sample": True,
            "topology_file": "sample",
            "trajectory_file": "sample",
            "cache_loaded": True,
            "precompute_progress": 1.0,
            "is_precomputing": False
        })
    
    if not topology_file or not trajectory_file:
        return jsonify({"error": "Both topology and trajectory files are required"}), 400
        
    try:
        topology_path = os.path.join(DATA_DIR, topology_file)
        trajectory_path = os.path.join(DATA_DIR, trajectory_file)
        
        analyzer = OptimizedDihedralAnalyzer(
            topology_path, 
            trajectory_path,
            cache_dir=CACHE_DIR,
            precompute=precompute
        )
        
        if precompute and not analyzer.cache.is_precomputing():
            analyzer._initialize_async()
        
        info = analyzer.get_trajectory_info()
        return jsonify(info)
    except Exception as e:
        logger.error(f"Failed to load trajectory: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/dihedrals/frame/<int:frame_idx>', methods=['GET'])
def get_frame_dihedrals(frame_idx):
    global analyzer, sample_data_cache
    use_sample = request.args.get('sample', 'true').lower() == 'true'
    use_batching = request.args.get('batch', 'true').lower() == 'true'
    
    start_time = time.time()
    
    if use_sample:
        if sample_data_cache is None:
            sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
        if frame_idx >= 0 and frame_idx < len(sample_data_cache["frames"]):
            frame_data = sample_data_cache["frames"][frame_idx]
            result = {
                "frame": frame_idx,
                "points": frame_data["points"],
                "n_residues": len(frame_data["points"]),
                "cache_hit": True,
                "response_time_ms": (time.time() - start_time) * 1000
            }
            return jsonify(result)
        return jsonify({"error": "Frame index out of range"}), 400
    
    if analyzer is None:
        return jsonify({"error": "No trajectory loaded. Call /api/trajectory/info first"}), 400
    
    if use_batching and not analyzer.cache.is_precomputing():
        result_holder = []
        event = threading.Event()
        
        def callback(result):
            result_holder.append(result)
            event.set()
        
        request_batcher.add_request(frame_idx, callback)
        
        if event.wait(timeout=30):
            result = result_holder[0]
            if "error" in result:
                return jsonify(result), 500
            result["response_time_ms"] = (time.time() - start_time) * 1000
            return jsonify(result)
        else:
            return jsonify({"error": "Request timeout"}), 504
    
    try:
        data = analyzer.get_frame_data(frame_idx)
        return jsonify(data)
    except Exception as e:
        logger.error(f"Failed to get frame {frame_idx}: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/dihedrals/batch', methods=['POST'])
def get_batch_dihedrals():
    global analyzer, sample_data_cache
    use_sample = request.args.get('sample', 'true').lower() == 'true'
    
    start_time = time.time()
    
    try:
        data = request.get_json()
        frames = data.get('frames', [])
        start = data.get('start')
        end = data.get('end')
        step = int(data.get('step', 1))
        
        if not frames and start is not None and end is not None:
            pass
        elif frames:
            start = min(frames)
            end = max(frames) + 1
        else:
            return jsonify({"error": "Either frames list or start/end must be provided"}), 400
        
        if use_sample:
            if sample_data_cache is None:
                sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
            
            if frames:
                sampled_frames = [sample_data_cache["frames"][f] 
                                  for f in frames if 0 <= f < len(sample_data_cache["frames"])]
            else:
                sampled_frames = sample_data_cache["frames"][start:end:step]
            
            result = {
                "n_frames": len(sampled_frames),
                "n_residues": sample_data_cache["n_residues"],
                "frames": sampled_frames,
                "start": start,
                "end": end,
                "is_sample": True,
                "response_time_ms": (time.time() - start_time) * 1000
            }
            return jsonify(result)
        
        if analyzer is None:
            return jsonify({"error": "No trajectory loaded"}), 400
        
        result = analyzer.get_batch_data(start, end, step=step)
        result["response_time_ms"] = (time.time() - start_time) * 1000
        
        if frames:
            frame_map = {f["frame"]: f for f in result["frames"]}
            result["frames"] = [frame_map[f] for f in frames if f in frame_map]
            result["n_frames"] = len(result["frames"])
        
        return jsonify(result)
    except Exception as e:
        logger.error(f"Failed to get batch data: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/dihedrals/all', methods=['GET'])
def get_all_dihedrals():
    global analyzer, sample_data_cache
    use_sample = request.args.get('sample', 'true').lower() == 'true'
    step = int(request.args.get('step', 1))
    
    if use_sample:
        if sample_data_cache is None:
            sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
        
        sampled_frames = sample_data_cache["frames"][::step]
        return jsonify({
            "n_frames": len(sampled_frames),
            "n_residues": sample_data_cache["n_residues"],
            "frames": sampled_frames,
            "is_sample": True
        })
    
    if analyzer is None:
        return jsonify({"error": "No trajectory loaded. Call /api/trajectory/info first"}), 400
        
    try:
        data = analyzer.get_all_data(step=step)
        return jsonify(data)
    except Exception as e:
        logger.error(f"Failed to get all data: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/dihedrals/range', methods=['GET'])
def get_dihedrals_range():
    global analyzer, sample_data_cache
    use_sample = request.args.get('sample', 'true').lower() == 'true'
    start = int(request.args.get('start', 0))
    end = int(request.args.get('end', 100))
    step = int(request.args.get('step', 1))
    
    if use_sample:
        if sample_data_cache is None:
            sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
        
        sampled_frames = sample_data_cache["frames"][start:end:step]
        return jsonify({
            "n_frames": len(sampled_frames),
            "n_residues": sample_data_cache["n_residues"],
            "frames": sampled_frames,
            "start": start,
            "end": end,
            "is_sample": True
        })
    
    if analyzer is None:
        return jsonify({"error": "No trajectory loaded"}), 400
        
    try:
        data = analyzer.get_batch_data(start, end, step=step)
        return jsonify(data)
    except Exception as e:
        logger.error(f"Failed to get range data: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/cache/clear', methods=['POST'])
def clear_cache():
    global analyzer
    
    try:
        import shutil
        if os.path.exists(CACHE_DIR):
            shutil.rmtree(CACHE_DIR)
            os.makedirs(CACHE_DIR, exist_ok=True)
        
        if analyzer is not None:
            analyzer.cache._memory_cache.clear()
            analyzer._phi_angles = None
            analyzer._psi_angles = None
        
        return jsonify({"status": "success", "message": "Cache cleared"})
    except Exception as e:
        logger.error(f"Failed to clear cache: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/cache/info', methods=['GET'])
def get_cache_info():
    try:
        cache_files = []
        total_size = 0
        
        if os.path.exists(CACHE_DIR):
            for f in os.listdir(CACHE_DIR):
                filepath = os.path.join(CACHE_DIR, f)
                if os.path.isfile(filepath):
                    size = os.path.getsize(filepath)
                    total_size += size
                    cache_files.append({
                        "name": f,
                        "size_bytes": size,
                        "size_mb": round(size / (1024 * 1024), 2)
                    })
        
        return jsonify({
            "cache_dir": CACHE_DIR,
            "num_files": len(cache_files),
            "total_size_bytes": total_size,
            "total_size_mb": round(total_size / (1024 * 1024), 2),
            "files": cache_files
        })
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route('/api/files', methods=['GET'])
def list_files():
    try:
        files = []
        if os.path.exists(DATA_DIR):
            for f in os.listdir(DATA_DIR):
                filepath = os.path.join(DATA_DIR, f)
                if os.path.isfile(filepath):
                    files.append({
                        "name": f,
                        "size_bytes": os.path.getsize(filepath),
                        "size_mb": round(os.path.getsize(filepath) / (1024 * 1024), 2)
                    })
        
        return jsonify({"files": files})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.before_request
def log_request_start():
    request._start_time = time.time()


@app.after_request
def log_request_end(response):
    if hasattr(request, '_start_time'):
        elapsed = (time.time() - request._start_time) * 1000
        if elapsed > 1000:
            logger.warning(f"Slow request: {request.path} took {elapsed:.1f}ms")
    return response


@app.route('/api/structure/outliers', methods=['GET'])
def get_outliers():
    global analyzer, sample_data_cache
    use_sample = request.args.get('sample', 'true').lower() == 'true'
    frame_idx = int(request.args.get('frame', 0))
    
    start_time = time.time()
    
    try:
        if use_sample:
            if sample_data_cache is None:
                sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
            
            if frame_idx >= 0 and frame_idx < len(sample_data_cache["frames"]):
                frame_data = sample_data_cache["frames"][frame_idx]
                outliers = get_outlier_residues(frame_data["points"])
                
                return jsonify({
                    "frame": frame_idx,
                    "outliers": outliers,
                    "n_outliers": len(outliers),
                    "n_residues": sample_data_cache["n_residues"],
                    "is_sample": True,
                    "response_time_ms": (time.time() - start_time) * 1000
                })
            return jsonify({"error": "Frame index out of range"}), 400
        
        if analyzer is None:
            return jsonify({"error": "No trajectory loaded"}), 400
        
        result = analyzer.get_outliers(frame_idx)
        result["response_time_ms"] = (time.time() - start_time) * 1000
        return jsonify(result)
    except Exception as e:
        logger.error(f"Failed to get outliers: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/structure/residue-pdb', methods=['POST'])
def get_residue_pdb():
    global analyzer, sample_data_cache
    use_sample = request.args.get('sample', 'true').lower() == 'true'
    frame_idx = int(request.args.get('frame', 0))
    neighborhood = int(request.args.get('neighborhood', 5))
    
    start_time = time.time()
    
    try:
        data = request.get_json()
        residues = data.get('residues', [])
        
        if not residues:
            return jsonify({"error": "No residues specified"}), 400
        
        if use_sample:
            if sample_data_cache is None:
                sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
            
            sample_pdb = generate_sample_pdb(sample_data_cache["n_residues"], frame_idx)
            extracted = extract_residue_pdb(sample_pdb, residues, neighborhood)
            
            return jsonify({
                "pdb_content": extracted,
                "residues": residues,
                "neighborhood": neighborhood,
                "frame": frame_idx,
                "is_sample": True,
                "n_atoms": extracted.count('\nATOM '),
                "response_time_ms": (time.time() - start_time) * 1000
            })
        
        if analyzer is None:
            return jsonify({"error": "No trajectory loaded"}), 400
        
        result = analyzer.get_residue_pdb(residues, frame_idx, neighborhood)
        result["response_time_ms"] = (time.time() - start_time) * 1000
        return jsonify(result)
    except Exception as e:
        logger.error(f"Failed to get residue PDB: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/api/structure/download-pdb', methods=['POST'])
def download_residue_pdb():
    global analyzer, sample_data_cache
    use_sample = request.args.get('sample', 'true').lower() == 'true'
    frame_idx = int(request.args.get('frame', 0))
    neighborhood = int(request.args.get('neighborhood', 5))
    
    try:
        data = request.get_json()
        residues = data.get('residues', [])
        
        if not residues:
            return jsonify({"error": "No residues specified"}), 400
        
        if use_sample:
            if sample_data_cache is None:
                sample_data_cache = generate_sample_data(n_frames=200, n_residues=60)
            
            sample_pdb = generate_sample_pdb(sample_data_cache["n_residues"], frame_idx)
            extracted = extract_residue_pdb(sample_pdb, residues, neighborhood)
        else:
            if analyzer is None:
                return jsonify({"error": "No trajectory loaded"}), 400
            result = analyzer.get_residue_pdb(residues, frame_idx, neighborhood)
            extracted = result["pdb_content"]
        
        filename = f"residues_{'_'.join(r.replace(' ', '') for r in residues)}_frame_{frame_idx}.pdb"
        
        response = app.response_class(
            response=extracted,
            mimetype='text/plain',
            headers={
                'Content-Disposition': f'attachment; filename="{filename}"'
            }
        )
        return response
    except Exception as e:
        logger.error(f"Failed to download residue PDB: {e}")
        return jsonify({"error": str(e)}), 500


if __name__ == '__main__':
    print("=" * 60)
    print("Protein Dynamics Analysis Server - Optimized Version")
    print("=" * 60)
    print(f"Data directory: {DATA_DIR}")
    print(f"Cache directory: {CACHE_DIR}")
    print("Features:")
    print("  ✅ Multi-level caching (memory + disk)")
    print("  ✅ Async precomputation")
    print("  ✅ Request batching")
    print("  ✅ Direct frame indexing")
    print("  ✅ Performance monitoring")
    print("=" * 60)
    app.run(host='0.0.0.0', port=5001, debug=True, threaded=True)
