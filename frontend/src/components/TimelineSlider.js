import React, { useState, useRef, useEffect } from 'react';

const TimelineSlider = ({ 
  currentFrame, 
  totalFrames, 
  onFrameChange, 
  onPlay, 
  onPause, 
  isPlaying,
  playbackSpeed = 500 
}) => {
  const [localFrame, setLocalFrame] = useState(currentFrame);
  const intervalRef = useRef(null);

  useEffect(() => {
    setLocalFrame(currentFrame);
  }, [currentFrame]);

  useEffect(() => {
    if (isPlaying) {
      intervalRef.current = setInterval(() => {
        setLocalFrame(prev => {
          const nextFrame = prev + 1;
          if (nextFrame >= totalFrames) {
            onPause();
            return totalFrames - 1;
          }
          onFrameChange(nextFrame);
          return nextFrame;
        });
      }, playbackSpeed);
    } else {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    }

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [isPlaying, totalFrames, onFrameChange, onPause, playbackSpeed]);

  const handleSliderChange = (e) => {
    const frame = parseInt(e.target.value);
    setLocalFrame(frame);
    onFrameChange(frame);
  };

  const handleReset = () => {
    setLocalFrame(0);
    onFrameChange(0);
  };

  const handleJumpToEnd = () => {
    setLocalFrame(totalFrames - 1);
    onFrameChange(totalFrames - 1);
  };

  const formatTime = (frame) => {
    const timeNs = (frame * 0.1).toFixed(1);
    return `${timeNs} ns`;
  };

  const getProgressColor = () => {
    const progress = (localFrame / totalFrames) * 100;
    if (progress < 30) return 'rgba(255, 99, 132, 0.8)';
    if (progress < 70) return 'rgba(255, 193, 7, 0.8)';
    return 'rgba(75, 192, 192, 0.8)';
  };

  return (
    <div style={{
      background: 'rgba(0, 0, 0, 0.3)',
      borderRadius: '16px',
      padding: '24px',
      boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)',
      backdropFilter: 'blur(10px)'
    }}>
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: '16px'
      }}>
        <h3 style={{ 
          margin: 0, 
          color: '#e0e0e0',
          fontSize: '16px',
          fontWeight: '600'
        }}>
          Trajectory Timeline
        </h3>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px'
        }}>
          <span style={{
            background: getProgressColor(),
            color: '#fff',
            padding: '6px 12px',
            borderRadius: '20px',
            fontSize: '12px',
            fontWeight: 'bold',
            boxShadow: '0 2px 8px rgba(0,0,0,0.2)'
          }}>
            Frame {localFrame + 1} / {totalFrames}
          </span>
          <span style={{
            color: '#888',
            fontSize: '12px'
          }}>
            {formatTime(localFrame)}
          </span>
        </div>
      </div>

      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: '16px',
        marginBottom: '20px'
      }}>
        <button
          onClick={handleReset}
          style={buttonStyle}
          title="Jump to Start"
        >
          ⏮
        </button>
        
        <button
          onClick={isPlaying ? onPause : onPlay}
          style={{
            ...buttonStyle,
            background: isPlaying 
              ? 'linear-gradient(135deg, #ff6b6b, #ee5a5a)' 
              : 'linear-gradient(135deg, #4fc3f7, #29b6f6)',
            minWidth: '50px'
          }}
          title={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? '⏸' : '▶'}
        </button>
        
        <button
          onClick={handleJumpToEnd}
          style={buttonStyle}
          title="Jump to End"
        >
          ⏭
        </button>

        <div style={{
          flex: 1,
          position: 'relative'
        }}>
          <div style={{
            position: 'absolute',
            top: '50%',
            left: 0,
            right: 0,
            height: '8px',
            transform: 'translateY(-50%)',
            background: 'rgba(255, 255, 255, 0.1)',
            borderRadius: '4px',
            overflow: 'hidden'
          }}>
            <div style={{
              height: '100%',
              width: `${(localFrame / totalFrames) * 100}%`,
              background: 'linear-gradient(90deg, #4fc3f7, #29b6f6)',
              borderRadius: '4px',
              transition: 'width 0.1s ease'
            }} />
          </div>
          <input
            type="range"
            min={0}
            max={totalFrames - 1}
            value={localFrame}
            onChange={handleSliderChange}
            style={{
              width: '100%',
              height: '8px',
              position: 'relative',
              zIndex: 1,
              opacity: 0,
              cursor: 'pointer',
              margin: 0
            }}
          />
          <div style={{
            position: 'absolute',
            top: '50%',
            left: `${(localFrame / totalFrames) * 100}%`,
            transform: 'translate(-50%, -50%)',
            width: '20px',
            height: '20px',
            background: 'linear-gradient(135deg, #4fc3f7, #29b6f6)',
            borderRadius: '50%',
            boxShadow: '0 2px 8px rgba(79, 195, 247, 0.5)',
            pointerEvents: 'none',
            zIndex: 2
          }} />
        </div>
      </div>

      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        padding: '0 8px'
      }}>
        <div style={phaseIndicatorStyle('Disordered', localFrame / totalFrames < 0.3)}>
          <div style={phaseDotStyle('rgba(255, 99, 132, 0.8)', localFrame / totalFrames < 0.3)} />
          <span>Phase 1: Disordered</span>
        </div>
        <div style={phaseIndicatorStyle('Folding', localFrame / totalFrames >= 0.3 && localFrame / totalFrames < 0.7)}>
          <div style={phaseDotStyle('rgba(255, 193, 7, 0.8)', localFrame / totalFrames >= 0.3 && localFrame / totalFrames < 0.7)} />
          <span>Phase 2: Folding</span>
        </div>
        <div style={phaseIndicatorStyle('Folded', localFrame / totalFrames >= 0.7)}>
          <div style={phaseDotStyle('rgba(75, 192, 192, 0.8)', localFrame / totalFrames >= 0.7)} />
          <span>Phase 3: Folded</span>
        </div>
      </div>
    </div>
  );
};

const buttonStyle = {
  width: '40px',
  height: '40px',
  borderRadius: '50%',
  border: 'none',
  background: 'rgba(255, 255, 255, 0.1)',
  color: '#e0e0e0',
  fontSize: '16px',
  cursor: 'pointer',
  transition: 'all 0.2s ease',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center'
};

const phaseIndicatorStyle = (label, isActive) => ({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  color: isActive ? '#e0e0e0' : '#666',
  fontSize: '12px',
  fontWeight: isActive ? '600' : 'normal',
  transition: 'all 0.3s ease'
});

const phaseDotStyle = (color, isActive) => ({
  width: isActive ? '12px' : '8px',
  height: isActive ? '12px' : '8px',
  borderRadius: '50%',
  background: color,
  boxShadow: isActive ? `0 0 10px ${color}` : 'none',
  transition: 'all 0.3s ease'
});

export default TimelineSlider;
