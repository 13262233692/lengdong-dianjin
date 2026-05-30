import axios from 'axios';

const API_BASE = '/api';

class DataService {
  constructor() {
    this.frameCache = new Map();
    this.pendingRequests = new Map();
    this.prefetchWindow = 10;
    this.debounceTimeout = null;
    this.debounceDelay = 50;
    this.batchWindow = 100;
    this.pendingBatch = [];
    this.batchTimeout = null;
    this.allDataLoaded = false;
    this.allData = null;
    this.isLoadingAll = false;
  }

  async loadAllData(step = 1) {
    if (this.allDataLoaded && this.allData) {
      return this.allData;
    }

    if (this.isLoadingAll) {
      return new Promise(resolve => {
        const checkInterval = setInterval(() => {
          if (this.allDataLoaded && this.allData) {
            clearInterval(checkInterval);
            resolve(this.allData);
          }
        }, 100);
      });
    }

    this.isLoadingAll = true;
    try {
      const response = await axios.get(`${API_BASE}/dihedrals/all?sample=true&step=${step}`);
      this.allData = response.data;
      this.allDataLoaded = true;
      
      response.data.frames.forEach(frame => {
        this.frameCache.set(frame.frame, frame);
      });
      
      console.log(`[DataService] Loaded ${response.data.n_frames} frames into cache`);
      return this.allData;
    } catch (error) {
      console.error('[DataService] Failed to load all data:', error);
      throw error;
    } finally {
      this.isLoadingAll = false;
    }
  }

  async getFrameData(frameIdx, useSample = true) {
    if (this.allDataLoaded && this.frameCache.has(frameIdx)) {
      return this.frameCache.get(frameIdx);
    }

    if (this.pendingRequests.has(frameIdx)) {
      return this.pendingRequests.get(frameIdx);
    }

    const promise = new Promise(async (resolve, reject) => {
      try {
        const response = await axios.get(
          `${API_BASE}/dihedrals/frame/${frameIdx}?sample=${useSample}`
        );
        
        this.frameCache.set(frameIdx, response.data);
        
        this._schedulePrefetch(frameIdx);
        
        resolve(response.data);
      } catch (error) {
        reject(error);
      } finally {
        this.pendingRequests.delete(frameIdx);
      }
    });

    this.pendingRequests.set(frameIdx, promise);
    return promise;
  }

  async getFrameDataDebounced(frameIdx, useSample = true) {
    if (this.allDataLoaded && this.frameCache.has(frameIdx)) {
      return this.frameCache.get(frameIdx);
    }

    return new Promise((resolve, reject) => {
      if (this.debounceTimeout) {
        clearTimeout(this.debounceTimeout);
      }

      this.debounceTimeout = setTimeout(async () => {
        try {
          const data = await this.getFrameData(frameIdx, useSample);
          resolve(data);
        } catch (error) {
          reject(error);
        }
      }, this.debounceDelay);
    });
  }

  async getFrameDataBatched(frameIdx, useSample = true) {
    if (this.allDataLoaded && this.frameCache.has(frameIdx)) {
      return this.frameCache.get(frameIdx);
    }

    return new Promise((resolve, reject) => {
      this.pendingBatch.push({ frameIdx, resolve, reject });

      if (!this.batchTimeout) {
        this.batchTimeout = setTimeout(() => {
          this._processBatch(useSample);
        }, this.batchWindow);
      }
    });
  }

  async _processBatch(useSample) {
    const batch = [...this.pendingBatch];
    this.pendingBatch = [];
    this.batchTimeout = null;

    if (batch.length === 0) return;

    const frames = batch.map(b => b.frameIdx);
    const uniqueFrames = [...new Set(frames)];

    if (uniqueFrames.length === 1) {
      const { frameIdx, resolve, reject } = batch[0];
      try {
        const data = await this.getFrameData(frameIdx, useSample);
        resolve(data);
      } catch (error) {
        reject(error);
      }
      return;
    }

    try {
      const response = await axios.post(
        `${API_BASE}/dihedrals/batch?sample=${useSample}`,
        { frames: uniqueFrames }
      );

      const frameMap = {};
      response.data.frames.forEach(f => {
        frameMap[f.frame] = f;
        this.frameCache.set(f.frame, f);
      });

      batch.forEach(({ frameIdx, resolve }) => {
        if (frameMap[frameIdx]) {
          resolve(frameMap[frameIdx]);
        } else {
          this.getFrameData(frameIdx, useSample).then(resolve).catch(() => {
            resolve({ frame: frameIdx, points: [], n_residues: 0 });
          });
        }
      });

      console.log(`[DataService] Batch processed ${uniqueFrames.length} frames`);
    } catch (error) {
      console.error('[DataService] Batch request failed:', error);
      
      batch.forEach(({ frameIdx, resolve, reject }) => {
        this.getFrameData(frameIdx, useSample).then(resolve).catch(reject);
      });
    }
  }

  _schedulePrefetch(currentFrame) {
    const prefetchFrames = [];
    for (let i = 1; i <= this.prefetchWindow; i++) {
      const nextFrame = currentFrame + i;
      if (!this.frameCache.has(nextFrame) && !this.pendingRequests.has(nextFrame)) {
        prefetchFrames.push(nextFrame);
      }
      
      const prevFrame = currentFrame - i;
      if (prevFrame >= 0 && !this.frameCache.has(prevFrame) && !this.pendingRequests.has(prevFrame)) {
        prefetchFrames.push(prevFrame);
      }
    }

    if (prefetchFrames.length > 0 && !this.allDataLoaded) {
      prefetchFrames.forEach(frame => {
        this.getFrameData(frame).catch(() => {});
      });
    }
  }

  async getBatchData(start, end, step = 1, useSample = true) {
    try {
      const response = await axios.post(
        `${API_BASE}/dihedrals/batch?sample=${useSample}`,
        { start, end, step }
      );

      response.data.frames.forEach(f => {
        this.frameCache.set(f.frame, f);
      });

      return response.data;
    } catch (error) {
      console.error('[DataService] Failed to get batch data:', error);
      throw error;
    }
  }

  async getTrajectoryInfo(useSample = true, precompute = true) {
    try {
      const params = new URLSearchParams({
        sample: useSample,
        precompute
      });
      const response = await axios.get(`${API_BASE}/trajectory/info?${params}`);
      return response.data;
    } catch (error) {
      console.error('[DataService] Failed to get trajectory info:', error);
      throw error;
    }
  }

  async getPrecomputeStatus() {
    try {
      const response = await axios.get(`${API_BASE}/precompute/status`);
      return response.data;
    } catch (error) {
      console.error('[DataService] Failed to get precompute status:', error);
      throw error;
    }
  }

  clearCache() {
    this.frameCache.clear();
    this.allDataLoaded = false;
    this.allData = null;
    console.log('[DataService] Cache cleared');
  }

  getCacheStats() {
    return {
      cachedFrames: this.frameCache.size,
      pendingRequests: this.pendingRequests.size,
      allDataLoaded: this.allDataLoaded
    };
  }

  setPrefetchWindow(size) {
    this.prefetchWindow = Math.max(0, size);
  }

  setDebounceDelay(ms) {
    this.debounceDelay = Math.max(0, ms);
  }

  setBatchWindow(ms) {
    this.batchWindow = Math.max(0, ms);
  }

  async getResiduePDB(residues, frameIdx = 0, useSample = true, neighborhood = 5) {
    try {
      const params = new URLSearchParams({
        sample: useSample,
        frame: frameIdx,
        neighborhood
      });
      
      const response = await axios.post(
        `${API_BASE}/structure/residue-pdb?${params}`,
        { residues }
      );
      return response.data;
    } catch (error) {
      console.error('[DataService] Failed to get residue PDB:', error);
      throw error;
    }
  }

  downloadPDB(pdbContent, filename = 'residues.pdb') {
    const blob = new Blob([pdbContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  async getOutlierResidues(frameIdx, useSample = true) {
    try {
      const response = await axios.get(
        `${API_BASE}/structure/outliers?sample=${useSample}&frame=${frameIdx}`
      );
      return response.data;
    } catch (error) {
      console.error('[DataService] Failed to get outlier residues:', error);
      throw error;
    }
  }
}

const dataService = new DataService();
export default dataService;
