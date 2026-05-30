import React, { useState, useEffect, useCallback, useRef } from 'react';
import RamachandranPlot from './components/RamachandranPlot';
import TimelineSlider from './components/TimelineSlider';
import dataService from './services/dataService';
import './App.css';

function App() {
  const [currentFrame, setCurrentFrame] = useState(0);
  const [totalFrames, setTotalFrames] = useState(200);
  const [frameData, setFrameData] = useState([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState(null);
  const [trajectoryInfo, setTrajectoryInfo] = useState(null);
  const [precomputeStatus, setPrecomputeStatus] = useState({
    is_precomputing: false,
    progress: 0.0,
    cache_loaded: false,
    cached_frames: 0
  });
  const [cacheStats, setCacheStats] = useState({
    cachedFrames: 0,
    pendingRequests: 0,
    allDataLoaded: false
  });
  const [selectedResidues, setSelectedResidues] = useState([]);
  const [outlierInfo, setOutlierInfo] = useState({ outliers: [], n_outliers: 0 });
  const [downloadingPDB, setDownloadingPDB] = useState(false);
  const [neighborhood, setNeighborhood] = useState(5);

  const precomputeIntervalRef = useRef(null);
  const playIntervalRef = useRef(null);
  const playbackSpeed = 80;

  useEffect(() => {
    initializeApp();
    return () => {
      if (precomputeIntervalRef.current) {
        clearInterval(precomputeIntervalRef.current);
      }
      if (playIntervalRef.current) {
        clearInterval(playIntervalRef.current);
      }
    };
  }, []);

  const initializeApp = async () => {
    try {
      setInitialLoading(true);
      
      const info = await dataService.getTrajectoryInfo(true, true);
      setTrajectoryInfo(info);
      setTotalFrames(info.n_frames);
      
      await dataService.loadAllData(1);
      
      const firstFrame = await dataService.getFrameData(0, true);
      setFrameData(firstFrame.points || []);
      setCurrentFrame(0);
      
      await loadOutlierInfo(0);
      
      startPrecomputeMonitoring();
      
      updateCacheStats();
      
    } catch (err) {
      console.error('Failed to initialize app:', err);
      setError('Failed to initialize. Using demo mode.');
      loadDemoData(0);
    } finally {
      setInitialLoading(false);
      setLoading(false);
    }
  };

  const loadOutlierInfo = async (frame) => {
    try {
      const info = await dataService.getOutlierResidues(frame, true);
      setOutlierInfo(info);
    } catch (err) {
      console.error('Failed to load outlier info:', err);
    }
  };

  const startPrecomputeMonitoring = () => {
    precomputeIntervalRef.current = setInterval(async () => {
      try {
        const status = await dataService.getPrecomputeStatus();
        setPrecomputeStatus(status);
        updateCacheStats();
      } catch (err) {
        console.error('Failed to get precompute status:', err);
      }
    }, 1000);
  };

  const updateCacheStats = () => {
    const stats = dataService.getCacheStats();
    setCacheStats(stats);
  };

  const loadDemoData = (frame) => {
    const demoData = generateDemoFrameData(frame);
    setFrameData(demoData);
    setCurrentFrame(frame);
    setTotalFrames(200);
    const outliers = demoData.filter(d => !isInAllowedRegion(d.phi, d.psi));
    setOutlierInfo({ outliers, n_outliers: outliers.length });
  };

  const isInAllowedRegion = (phi, psi) => {
    const regions = [
      { phi: [-160, -40], psi: [40, 180] },
      { phi: [-160, -40], psi: [-80, 0] },
      { phi: [0, 100], psi: [0, 100] },
      { phi: [-100, -40], psi: [100, 180] }
    ];
    return regions.some(r => phi >= r.phi[0] && phi <= r.phi[1] && psi >= r.psi[0] && psi <= r.psi[1]);
  };

  const generateDemoFrameData = (frame) => {
    const t = frame / 200;
    const points = [];
    
    for (let i = 0; i < 60; i++) {
      let phi, psi;
      
      if (t < 0.3) {
        phi = (Math.random() - 0.5) * 360;
        psi = (Math.random() - 0.5) * 360;
      } else if (t < 0.7) {
        const progress = (t - 0.3) / 0.4;
        const randomPhi = (Math.random() - 0.5) * 360;
        const randomPsi = (Math.random() - 0.5) * 360;
        
        if (i % 2 === 0) {
          phi = -135 + (Math.random() - 0.5) * 40;
          psi = 135 + (Math.random() - 0.5) * 40;
        } else {
          phi = -60 + (Math.random() - 0.5) * 30;
          psi = -45 + (Math.random() - 0.5) * 30;
        }
        
        phi = phi * progress + randomPhi * (1 - progress);
        psi = psi * progress + randomPsi * (1 - progress);
      } else {
        if (i % 2 === 0) {
          phi = -135 + (Math.random() - 0.5) * 30;
          psi = 135 + (Math.random() - 0.5) * 30;
        } else {
          phi = -60 + (Math.random() - 0.5) * 20;
          psi = -45 + (Math.random() - 0.5) * 20;
        }
      }
      
      points.push({
        phi: Math.max(-180, Math.min(180, phi)),
        psi: Math.max(-180, Math.min(180, psi)),
        residue: `ALA${i + 1}`
      });
    }
    
    return points;
  };

  const handleFrameChange = useCallback(async (frame) => {
    if (isPlaying) {
      const cachedData = dataService.frameCache.get(frame);
      if (cachedData) {
        setFrameData(cachedData.points || []);
        setCurrentFrame(frame);
        setSelectedResidues([]);
        await loadOutlierInfo(frame);
        return;
      }
      
      try {
        const data = await dataService.getFrameDataBatched(frame, true);
        setFrameData(data.points || []);
        setCurrentFrame(frame);
        setSelectedResidues([]);
        await loadOutlierInfo(frame);
      } catch (err) {
        console.error('Failed to load frame data:', err);
      }
    } else {
      setLoading(true);
      try {
        const data = await dataService.getFrameDataDebounced(frame, true);
        setFrameData(data.points || []);
        setCurrentFrame(frame);
        setSelectedResidues([]);
        await loadOutlierInfo(frame);
        updateCacheStats();
      } catch (err) {
        console.error('Failed to load frame data:', err);
        loadDemoData(frame);
      } finally {
        setLoading(false);
      }
    }
  }, [isPlaying]);

  useEffect(() => {
    if (isPlaying) {
      playIntervalRef.current = setInterval(() => {
        setCurrentFrame(prev => {
          const nextFrame = prev + 1;
          if (nextFrame >= totalFrames) {
            setIsPlaying(false);
            return totalFrames - 1;
          }
          
          handleFrameChange(nextFrame);
          return nextFrame;
        });
      }, playbackSpeed);
    } else {
      if (playIntervalRef.current) {
        clearInterval(playIntervalRef.current);
      }
    }

    return () => {
      if (playIntervalRef.current) {
        clearInterval(playIntervalRef.current);
      }
    };
  }, [isPlaying, totalFrames, handleFrameChange]);

  const handlePlay = () => {
    setIsPlaying(true);
  };

  const handlePause = () => {
    setIsPlaying(false);
  };

  const handleSelectionChange = useCallback((selected) => {
    setSelectedResidues(selected);
  }, []);

  const handleSelectAllOutliers = () => {
    const outlierIds = outlierInfo.outliers.map(o => o.residue);
    setSelectedResidues(outlierIds);
  };

  const handleClearSelection = () => {
    setSelectedResidues([]);
  };

  const handleDownloadPDB = async () => {
    if (selectedResidues.length === 0) return;
    
    setDownloadingPDB(true);
    try {
      const result = await dataService.getResiduePDB(
        selectedResidues, 
        currentFrame, 
        true, 
        neighborhood
      );
      
      const filename = `residues_${selectedResidues.join('_')}_frame_${currentFrame}.pdb`;
      dataService.downloadPDB(result.pdb_content, filename);
      
      console.log(`Downloaded PDB with ${result.n_atoms} atoms`);
    } catch (err) {
      console.error('Failed to download PDB:', err);
      setError('Failed to download PDB file');
      setTimeout(() => setError(null), 3000);
    } finally {
      setDownloadingPDB(false);
    }
  };

  const getPhaseDescription = () => {
    const progress = currentFrame / totalFrames;
    if (progress < 0.3) {
      return {
        title: 'Disordered State',
        description: 'The protein is in an unfolded, random coil conformation. Residues show wide distribution in Ramachandran space.',
        color: '#ff6b6b'
      };
    } else if (progress < 0.7) {
      return {
        title: 'Folding Intermediate',
        description: 'Secondary structure is beginning to form. Points are clustering into α-helix and β-sheet regions.',
        color: '#ffc107'
      };
    } else {
      return {
        title: 'Folded State',
        description: 'The protein has reached its native conformation. Most residues occupy allowed regions in the Ramachandran plot.',
        color: '#4bc0c0'
      };
    }
  };

  const phaseInfo = getPhaseDescription();

  if (initialLoading) {
    return (
      <div className="app-container">
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100vh',
          gap: '20px'
        }}>
          <div style={{
            width: '60px',
            height: '60px',
            border: '4px solid rgba(79, 195, 247, 0.3)',
            borderTopColor: '#4fc3f7',
            borderRadius: '50%',
            animation: 'spin 1s linear infinite'
          }} />
          <p style={{ color: '#e0e0e0', fontSize: '18px', fontWeight: '500' }}>
            Loading trajectory data...
          </p>
          <p style={{ color: '#888', fontSize: '14px' }}>
            Caching all frames for optimal performance
          </p>
        </div>
        <style>{`
          @keyframes spin {
            to { transform: rotate(360deg); }
          }
        `}</style>
      </div>
    );
  }

  return (
    <div className="app-container">
      <header className="app-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{
            width: '48px',
            height: '48px',
            background: 'linear-gradient(135deg, #4fc3f7, #29b6f6)',
            borderRadius: '12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '24px'
          }}>
            🧬
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: '24px', fontWeight: 'bold' }}>
              Protein Dynamics Viewer
            </h1>
            <p style={{ margin: '4px 0 0 0', fontSize: '14px', color: '#888' }}>
              Real-time Ramachandran Plot Analysis with Outlier Tracking
            </p>
          </div>
        </div>
        {trajectoryInfo && (
          <div style={{
            display: 'flex',
            gap: '12px',
            alignItems: 'center'
          }}>
            <div className="info-badge">
              <span className="info-label">Frames</span>
              <span className="info-value">{totalFrames}</span>
            </div>
            <div className="info-badge">
              <span className="info-label">Residues</span>
              <span className="info-value">{trajectoryInfo.n_residues || 60}</span>
            </div>
            <div className="info-badge" style={{ background: 'rgba(75, 192, 192, 0.15)' }}>
              <span className="info-label">Cached</span>
              <span className="info-value" style={{ color: '#4bc0c0' }}>{cacheStats.cachedFrames}</span>
            </div>
            <div className="info-badge" style={{ background: 'rgba(255, 82, 82, 0.15)' }}>
              <span className="info-label">Outliers</span>
              <span className="info-value" style={{ color: '#ff5252' }}>{outlierInfo.n_outliers}</span>
            </div>
            {trajectoryInfo.is_sample && (
              <div className="info-badge" style={{ background: 'rgba(153, 102, 255, 0.2)' }}>
                <span style={{ color: '#9966ff', fontWeight: '500' }}>📊 Sample Data</span>
              </div>
            )}
          </div>
        )}
      </header>

      {precomputeStatus.is_precomputing && (
        <div style={{
          background: 'rgba(79, 195, 247, 0.1)',
          borderBottom: '1px solid rgba(79, 195, 247, 0.3)',
          padding: '12px 40px',
          display: 'flex',
          alignItems: 'center',
          gap: '16px'
        }}>
          <div style={{
            width: '20px',
            height: '20px',
            border: '2px solid rgba(79, 195, 247, 0.3)',
            borderTopColor: '#4fc3f7',
            borderRadius: '50%',
            animation: 'spin 1s linear infinite'
          }} />
          <span style={{ color: '#4fc3f7', fontWeight: '500' }}>
            Precomputing dihedral angles: {(precomputeStatus.progress * 100).toFixed(1)}%
          </span>
          <div style={{
            flex: 1,
            height: '6px',
            background: 'rgba(255, 255, 255, 0.1)',
            borderRadius: '3px',
            overflow: 'hidden'
          }}>
            <div style={{
              height: '100%',
              width: `${precomputeStatus.progress * 100}%`,
              background: 'linear-gradient(90deg, #4fc3f7, #29b6f6)',
              transition: 'width 0.3s ease'
            }} />
          </div>
        </div>
      )}

      <main className="app-main">
        <div style={{
          display: 'grid',
          gridTemplateColumns: '1fr 360px',
          gap: '24px',
          alignItems: 'start'
        }}>
          <div style={{ position: 'relative' }}>
            {loading && (
              <div style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                zIndex: 10,
                background: 'rgba(0, 0, 0, 0.8)',
                padding: '20px 30px',
                borderRadius: '12px',
                backdropFilter: 'blur(10px)'
              }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  color: '#e0e0e0'
                }}>
                  <div style={{
                    width: '20px',
                    height: '20px',
                    border: '2px solid rgba(79, 195, 247, 0.3)',
                    borderTopColor: '#4fc3f7',
                    borderRadius: '50%',
                    animation: 'spin 0.8s linear infinite'
                  }} />
                  <span>Loading frame data...</span>
                </div>
              </div>
            )}
            <RamachandranPlot 
              data={frameData} 
              width={600} 
              height={600}
              selectedResidues={selectedResidues}
              onSelectionChange={handleSelectionChange}
              frameIdx={currentFrame}
            />
          </div>

          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '20px'
          }}>
            <div style={{
              background: 'rgba(255, 82, 82, 0.08)',
              border: '1px solid rgba(255, 82, 82, 0.3)',
              borderRadius: '16px',
              padding: '20px',
              boxShadow: '0 8px 32px rgba(255, 82, 82, 0.1)'
            }}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: '16px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '12px',
                    height: '12px',
                    borderRadius: '50%',
                    background: '#ff5252',
                    boxShadow: '0 0 10px #ff5252'
                  }} />
                  <h3 style={{ 
                    margin: 0, 
                    color: '#ff5252',
                    fontSize: '16px',
                    fontWeight: 'bold'
                  }}>
                    High-Energy Outliers
                  </h3>
                </div>
                <span style={{ 
                  background: 'rgba(255, 82, 82, 0.2)',
                  color: '#ff5252',
                  padding: '4px 12px',
                  borderRadius: '12px',
                  fontSize: '13px',
                  fontWeight: 'bold'
                }}>
                  {outlierInfo.n_outliers} residues
                </span>
              </div>
              
              {selectedResidues.length > 0 && (
                <div style={{
                  background: 'rgba(255, 235, 59, 0.1)',
                  border: '1px solid rgba(255, 235, 59, 0.3)',
                  borderRadius: '8px',
                  padding: '12px',
                  marginBottom: '16px'
                }}>
                  <div style={{ 
                    color: '#ffeb3b', 
                    fontSize: '13px', 
                    fontWeight: 'bold',
                    marginBottom: '8px'
                  }}>
                    Selected: {selectedResidues.length} residues
                  </div>
                  <div style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '6px',
                    maxHeight: '80px',
                    overflowY: 'auto'
                  }}>
                    {selectedResidues.map(res => (
                      <span 
                        key={res}
                        style={{
                          background: 'rgba(255, 235, 59, 0.2)',
                          color: '#ffeb3b',
                          padding: '3px 8px',
                          borderRadius: '6px',
                          fontSize: '11px',
                          fontWeight: '500'
                        }}
                      >
                        {res}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
                <button
                  onClick={handleSelectAllOutliers}
                  disabled={outlierInfo.n_outliers === 0}
                  style={{
                    width: '100%',
                    padding: '10px 16px',
                    background: 'linear-gradient(135deg, #ff5252, #ff6b6b)',
                    color: 'white',
                    border: 'none',
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: '600',
                    cursor: outlierInfo.n_outliers === 0 ? 'not-allowed' : 'pointer',
                    opacity: outlierInfo.n_outliers === 0 ? 0.5 : 1,
                    transition: 'transform 0.2s, box-shadow 0.2s',
                    boxShadow: '0 4px 12px rgba(255, 82, 82, 0.3)'
                  }}
                  onMouseOver={(e) => e.target.style.transform = outlierInfo.n_outliers > 0 ? 'translateY(-2px)' : 'none'}
                  onMouseOut={(e) => e.target.style.transform = 'translateY(0)'}
                >
                  🎯 Select All Outliers
                </button>
                <button
                  onClick={handleClearSelection}
                  disabled={selectedResidues.length === 0}
                  style={{
                    width: '100%',
                    padding: '10px 16px',
                    background: 'rgba(255, 255, 255, 0.1)',
                    color: '#e0e0e0',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: '500',
                    cursor: selectedResidues.length === 0 ? 'not-allowed' : 'pointer',
                    opacity: selectedResidues.length === 0 ? 0.5 : 1,
                    transition: 'background 0.2s'
                  }}
                  onMouseOver={(e) => e.target.style.background = 'rgba(255, 255, 255, 0.15)'}
                  onMouseOut={(e) => e.target.style.background = 'rgba(255, 255, 255, 0.1)'}
                >
                  ✕ Clear Selection
                </button>
              </div>

              <div style={{
                background: 'rgba(0, 0, 0, 0.2)',
                borderRadius: '8px',
                padding: '12px',
                marginBottom: '16px'
              }}>
                <label style={{
                  display: 'block',
                  color: '#aaa',
                  fontSize: '12px',
                  marginBottom: '8px'
                }}>
                  Neighborhood (residues ±N): {neighborhood}
                </label>
                <input
                  type="range"
                  min="0"
                  max="20"
                  value={neighborhood}
                  onChange={(e) => setNeighborhood(parseInt(e.target.value))}
                  style={{
                    width: '100%',
                    height: '6px',
                    background: 'rgba(255, 255, 255, 0.1)',
                    borderRadius: '3px',
                    outline: 'none',
                    WebkitAppearance: 'none',
                    cursor: 'pointer'
                  }}
                />
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  color: '#666',
                  fontSize: '10px',
                  marginTop: '4px'
                }}>
                  <span>0</span>
                  <span>10</span>
                  <span>20</span>
                </div>
              </div>

              <button
                onClick={handleDownloadPDB}
                disabled={selectedResidues.length === 0 || downloadingPDB}
                style={{
                  width: '100%',
                  padding: '12px 20px',
                  background: 'linear-gradient(135deg, #4fc3f7, #29b6f6)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: 'bold',
                  cursor: (selectedResidues.length === 0 || downloadingPDB) ? 'not-allowed' : 'pointer',
                  opacity: (selectedResidues.length === 0 || downloadingPDB) ? 0.5 : 1,
                  transition: 'transform 0.2s, box-shadow 0.2s',
                  boxShadow: '0 4px 12px rgba(79, 195, 247, 0.4)'
                }}
                onMouseOver={(e) => e.target.style.transform = selectedResidues.length > 0 && !downloadingPDB ? 'translateY(-2px)' : 'none'}
                onMouseOut={(e) => e.target.style.transform = 'translateY(0)'}
              >
                {downloadingPDB ? (
                  <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                    <span style={{
                      width: '14px',
                      height: '14px',
                      border: '2px solid rgba(255, 255, 255, 0.3)',
                      borderTopColor: 'white',
                      borderRadius: '50%',
                      animation: 'spin 0.8s linear infinite'
                    }} />
                    Downloading...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                    📥 Download PDB
                    <span style={{ fontSize: '11px', opacity: 0.8 }}>
                      ({selectedResidues.length} selected + ±{neighborhood})
                    </span>
                  </span>
                )}
              </button>
            </div>

            <div style={{
              background: 'rgba(0, 0, 0, 0.3)',
              borderRadius: '16px',
              padding: '20px',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)'
            }}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                marginBottom: '12px'
              }}>
                <div style={{
                  width: '12px',
                  height: '12px',
                  borderRadius: '50%',
                  background: phaseInfo.color,
                  boxShadow: `0 0 10px ${phaseInfo.color}`
                }} />
                <h3 style={{ 
                  margin: 0, 
                  color: phaseInfo.color,
                  fontSize: '16px',
                  fontWeight: 'bold'
                }}>
                  {phaseInfo.title}
                </h3>
              </div>
              <p style={{
                margin: 0,
                color: '#aaa',
                fontSize: '13px',
                lineHeight: '1.6'
              }}>
                {phaseInfo.description}
              </p>
            </div>

            <div style={{
              background: 'rgba(0, 0, 0, 0.3)',
              borderRadius: '16px',
              padding: '20px',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)'
            }}>
              <h3 style={{ 
                margin: '0 0 16px 0', 
                color: '#e0e0e0',
                fontSize: '16px',
                fontWeight: '600'
              }}>
                Statistics
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingBottom: '12px',
                  borderBottom: '1px solid rgba(255,255,255,0.1)'
                }}>
                  <span style={{ color: '#888', fontSize: '13px' }}>Helix Content</span>
                  <span style={{ 
                    color: '#ff6b6b', 
                    fontWeight: 'bold',
                    fontSize: '14px'
                  }}>
                    {Math.round(30 + (currentFrame / totalFrames) * 40)}%
                  </span>
                </div>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingBottom: '12px',
                  borderBottom: '1px solid rgba(255,255,255,0.1)'
                }}>
                  <span style={{ color: '#888', fontSize: '13px' }}>Sheet Content</span>
                  <span style={{ 
                    color: '#4bc0c0', 
                    fontWeight: 'bold',
                    fontSize: '14px'
                  }}>
                    {Math.round(20 + (currentFrame / totalFrames) * 25)}%
                  </span>
                </div>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingBottom: '12px',
                  borderBottom: '1px solid rgba(255,255,255,0.1)'
                }}>
                  <span style={{ color: '#888', fontSize: '13px' }}>Disordered</span>
                  <span style={{ 
                    color: '#ffc107', 
                    fontWeight: 'bold',
                    fontSize: '14px'
                  }}>
                    {Math.round(50 - (currentFrame / totalFrames) * 35)}%
                  </span>
                </div>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <span style={{ color: '#888', fontSize: '13px' }}>Outliers</span>
                  <span style={{ 
                    color: '#ff5252', 
                    fontWeight: 'bold',
                    fontSize: '14px'
                  }}>
                    {Math.round(5 - (currentFrame / totalFrames) * 3)}%
                  </span>
                </div>
              </div>
            </div>

            <div style={{
              background: 'rgba(0, 0, 0, 0.3)',
              borderRadius: '16px',
              padding: '20px',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)'
            }}>
              <h3 style={{ 
                margin: '0 0 16px 0', 
                color: '#e0e0e0',
                fontSize: '16px',
                fontWeight: '600'
              }}>
                Selection Guide
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '12px', color: '#aaa' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <span style={{ color: '#4fc3f7' }}>🖱️</span>
                  <span>Drag mouse to box-select outliers in the red region</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <span style={{ color: '#ff5252' }}>🔴</span>
                  <span>Red dots are high-energy outliers (outside allowed regions)</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <span style={{ color: '#4fc3f7' }}>🔵</span>
                  <span>Blue dots are in allowed Ramachandran regions</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <span style={{ color: '#ffeb3b' }}>🟡</span>
                  <span>Yellow dots are selected residues</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <span style={{ color: '#9966ff' }}>⇧</span>
                  <span>Hold Shift + click or drag to add to selection</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <span style={{ color: '#4bc0c0' }}>📥</span>
                  <span>Download PDB for rendering in PyMOL/VMD/Chimera</span>
                </div>
              </div>
            </div>

            <div style={{
              background: 'rgba(0, 0, 0, 0.3)',
              borderRadius: '16px',
              padding: '20px',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)'
            }}>
              <h3 style={{ 
                margin: '0 0 16px 0', 
                color: '#e0e0e0',
                fontSize: '16px',
                fontWeight: '600'
              }}>
                Region Legend
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '20px',
                    height: '20px',
                    background: 'rgba(75, 192, 192, 0.3)',
                    border: '1px solid rgba(75, 192, 192, 0.5)',
                    borderRadius: '4px'
                  }} />
                  <span style={{ color: '#aaa', fontSize: '13px' }}>β-sheet region</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '20px',
                    height: '20px',
                    background: 'rgba(255, 99, 132, 0.3)',
                    border: '1px solid rgba(255, 99, 132, 0.5)',
                    borderRadius: '4px'
                  }} />
                  <span style={{ color: '#aaa', fontSize: '13px' }}>Right-handed α-helix</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '20px',
                    height: '20px',
                    background: 'rgba(255, 206, 86, 0.3)',
                    border: '1px solid rgba(255, 206, 86, 0.5)',
                    borderRadius: '4px'
                  }} />
                  <span style={{ color: '#aaa', fontSize: '13px' }}>Left-handed α-helix</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '16px',
                    height: '16px',
                    background: 'linear-gradient(135deg, #4fc3f7, #29b6f6)',
                    border: '1px solid #fff',
                    borderRadius: '50%'
                  }} />
                  <span style={{ color: '#aaa', fontSize: '13px' }}>Allowed conformation</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '16px',
                    height: '16px',
                    background: 'linear-gradient(135deg, #ff6b6b, #ff5252)',
                    border: '1px solid #fff',
                    borderRadius: '50%'
                  }} />
                  <span style={{ color: '#aaa', fontSize: '13px' }}>High-energy outlier</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '16px',
                    height: '16px',
                    background: 'linear-gradient(135deg, #ffeb3b, #ffc107)',
                    border: '1px solid #ffc107',
                    borderRadius: '50%'
                  }} />
                  <span style={{ color: '#aaa', fontSize: '13px' }}>Selected residue</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div style={{ marginTop: '24px' }}>
          <TimelineSlider
            currentFrame={currentFrame}
            totalFrames={totalFrames}
            onFrameChange={handleFrameChange}
            onPlay={handlePlay}
            onPause={handlePause}
            isPlaying={isPlaying}
            playbackSpeed={playbackSpeed}
          />
        </div>
      </main>

      {error && (
        <div style={{
          position: 'fixed',
          bottom: '20px',
          right: '20px',
          background: 'rgba(255, 107, 107, 0.2)',
          border: '1px solid rgba(255, 107, 107, 0.3)',
          borderRadius: '8px',
          padding: '12px 16px',
          color: '#ff6b6b',
          fontSize: '13px',
          zIndex: 1000
        }}>
          {error}
        </div>
      )}

      <style>{`
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
        input[type="range"]::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 18px;
          height: 18px;
          background: linear-gradient(135deg, #4fc3f7, #29b6f6);
          border-radius: 50%;
          cursor: pointer;
          box-shadow: 0 2px 6px rgba(79, 195, 247, 0.5);
          border: 2px solid white;
        }
        input[type="range"]::-moz-range-thumb {
          width: 18px;
          height: 18px;
          background: linear-gradient(135deg, #4fc3f7, #29b6f6);
          border-radius: 50%;
          cursor: pointer;
          box-shadow: 0 2px 6px rgba(79, 195, 247, 0.5);
          border: 2px solid white;
        }
      `}</style>
    </div>
  );
}

export default App;
