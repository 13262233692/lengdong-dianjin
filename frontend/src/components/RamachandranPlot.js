import React, { useRef, useEffect, useMemo, useCallback } from 'react';
import * as d3 from 'd3';

const RamachandranPlot = ({ 
  data, 
  width = 600, 
  height = 600, 
  selectedResidues = [],
  onSelectionChange,
  frameIdx = 0
}) => {
  const svgRef = useRef(null);
  const tooltipRef = useRef(null);
  const brushRef = useRef(null);
  const gRef = useRef(null);

  const preferredRegions = useMemo(() => [
    { name: 'β-sheet', phi: [-160, -40], psi: [40, 180], color: 'rgba(75, 192, 192, 0.15)' },
    { name: 'Right α-helix', phi: [-160, -40], psi: [-80, 0], color: 'rgba(255, 99, 132, 0.15)' },
    { name: 'Left α-helix', phi: [0, 100], psi: [0, 100], color: 'rgba(255, 206, 86, 0.15)' },
    { name: 'PPII helix', phi: [-100, -40], psi: [100, 180], color: 'rgba(153, 102, 255, 0.15)' }
  ], []);

  const isInAllowedRegion = useCallback((phi, psi) => {
    return preferredRegions.some(region => {
      const phiInRange = phi >= region.phi[0] && phi <= region.phi[1];
      const psiInRange = psi >= region.psi[0] && psi <= region.psi[1];
      return phiInRange && psiInRange;
    });
  }, [preferredRegions]);

  const getPointColor = useCallback((d) => {
    if (selectedResidues.includes(d.residue)) {
      return '#ffeb3b';
    }
    return isInAllowedRegion(d.phi, d.psi) ? '#4fc3f7' : '#ff5252';
  }, [selectedResidues, isInAllowedRegion]);

  const getPointRadius = useCallback((d) => {
    if (selectedResidues.includes(d.residue)) {
      return 7;
    }
    return isInAllowedRegion(d.phi, d.psi) ? 4 : 5;
  }, [selectedResidues, isInAllowedRegion]);

  const handleBrushEnd = useCallback((event, data, xScale, yScale) => {
    if (!event.selection || !onSelectionChange) {
      if (brushRef.current) {
        d3.select(brushRef.current).call(d3.brush().clear);
      }
      return;
    }

    const [[x0, y0], [x1, y1]] = event.selection;
    const phi0 = xScale.invert(x0);
    const phi1 = xScale.invert(x1);
    const psi0 = yScale.invert(y1);
    const psi1 = yScale.invert(y0);

    const phiMin = Math.min(phi0, phi1);
    const phiMax = Math.max(phi0, phi1);
    const psiMin = Math.min(psi0, psi1);
    const psiMax = Math.max(psi0, psi1);

    const selected = data
      .filter(d => {
        const inPhi = d.phi >= phiMin && d.phi <= phiMax;
        const inPsi = d.psi >= psiMin && d.psi <= psiMax;
        const isOutlier = !isInAllowedRegion(d.phi, d.psi);
        return inPhi && inPsi && isOutlier;
      })
      .map(d => d.residue);

    if (event.sourceEvent && event.sourceEvent.shiftKey) {
      const combined = [...new Set([...selectedResidues, ...selected])];
      onSelectionChange(combined);
    } else {
      onSelectionChange(selected);
    }

    if (brushRef.current) {
      d3.select(brushRef.current).call(d3.brush().clear);
    }
  }, [onSelectionChange, selectedResidues, isInAllowedRegion]);

  useEffect(() => {
    if (!svgRef.current || !data || data.length === 0) return;

    const svg = d3.select(svgRef.current);
    svg.selectAll('*').remove();

    const margin = { top: 50, right: 50, bottom: 60, left: 70 };
    const innerWidth = width - margin.left - margin.right;
    const innerHeight = height - margin.top - margin.bottom;

    const xScale = d3.scaleLinear()
      .domain([-180, 180])
      .range([0, innerWidth]);

    const yScale = d3.scaleLinear()
      .domain([-180, 180])
      .range([innerHeight, 0]);

    const g = svg.append('g')
      .attr('transform', `translate(${margin.left},${margin.top})`);
    gRef.current = g.node();

    const defs = svg.append('defs');
    
    const normalGradient = defs.append('radialGradient')
      .attr('id', 'pointGradientNormal');
    normalGradient.append('stop').attr('offset', '0%').attr('stop-color', '#4fc3f7').attr('stop-opacity', 1);
    normalGradient.append('stop').attr('offset', '100%').attr('stop-color', '#29b6f6').attr('stop-opacity', 0.8);

    const outlierGradient = defs.append('radialGradient')
      .attr('id', 'pointGradientOutlier');
    outlierGradient.append('stop').attr('offset', '0%').attr('stop-color', '#ff6b6b').attr('stop-opacity', 1);
    outlierGradient.append('stop').attr('offset', '100%').attr('stop-color', '#ff5252').attr('stop-opacity', 0.9);

    const selectedGradient = defs.append('radialGradient')
      .attr('id', 'pointGradientSelected');
    selectedGradient.append('stop').attr('offset', '0%').attr('stop-color', '#ffeb3b').attr('stop-opacity', 1);
    selectedGradient.append('stop').attr('offset', '100%').attr('stop-color', '#ffc107').attr('stop-opacity', 0.95);

    preferredRegions.forEach(region => {
      g.append('rect')
        .attr('x', xScale(region.phi[0]))
        .attr('y', yScale(region.psi[1]))
        .attr('width', xScale(region.phi[1]) - xScale(region.phi[0]))
        .attr('height', yScale(region.psi[0]) - yScale(region.psi[1]))
        .attr('fill', region.color)
        .attr('stroke', 'rgba(255,255,255,0.3)')
        .attr('stroke-width', 1)
        .attr('rx', 4);
    });

    const outlierOutline = g.append('rect')
      .attr('x', xScale(-180))
      .attr('y', yScale(180))
      .attr('width', xScale(180) - xScale(-180))
      .attr('height', yScale(-180) - yScale(180))
      .attr('fill', 'none')
      .attr('stroke', 'rgba(255, 82, 82, 0.3)')
      .attr('stroke-width', 2)
      .attr('stroke-dasharray', '5,5')
      .attr('rx', 4);

    const gridLines = [-180, -90, 0, 90, 180];
    
    gridLines.forEach(v => {
      g.append('line')
        .attr('x1', xScale(v))
        .attr('x2', xScale(v))
        .attr('y1', 0)
        .attr('y2', innerHeight)
        .attr('stroke', 'rgba(255,255,255,0.1)')
        .attr('stroke-width', 1);
    });

    gridLines.forEach(v => {
      g.append('line')
        .attr('x1', 0)
        .attr('x2', innerWidth)
        .attr('y1', yScale(v))
        .attr('y2', yScale(v))
        .attr('stroke', 'rgba(255,255,255,0.1)')
        .attr('stroke-width', 1);
    });

    const xAxis = d3.axisBottom(xScale)
      .tickValues([-180, -90, 0, 90, 180])
      .tickFormat(d => d + '°');

    const yAxis = d3.axisLeft(yScale)
      .tickValues([-180, -90, 0, 90, 180])
      .tickFormat(d => d + '°');

    g.append('g')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(xAxis)
      .selectAll('text')
      .attr('fill', '#e0e0e0')
      .attr('font-size', '12px');
    
    g.selectAll('.domain, .tick line')
      .attr('stroke', 'rgba(255,255,255,0.3)');

    g.append('g')
      .call(yAxis)
      .selectAll('text')
      .attr('fill', '#e0e0e0')
      .attr('font-size', '12px');

    g.append('text')
      .attr('x', innerWidth / 2)
      .attr('y', innerHeight + 45)
      .attr('text-anchor', 'middle')
      .attr('fill', '#e0e0e0')
      .attr('font-size', '14px')
      .attr('font-weight', 'bold')
      .text('Phi (φ)');

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('x', -innerHeight / 2)
      .attr('y', -50)
      .attr('text-anchor', 'middle')
      .attr('fill', '#e0e0e0')
      .attr('font-size', '14px')
      .attr('font-weight', 'bold')
      .text('Psi (ψ)');

    const points = g.selectAll('.point')
      .data(data)
      .enter()
      .append('circle')
      .attr('class', d => `point ${selectedResidues.includes(d.residue) ? 'selected' : ''} ${!isInAllowedRegion(d.phi, d.psi) ? 'outlier' : ''}`)
      .attr('cx', d => xScale(d.phi))
      .attr('cy', d => yScale(d.psi))
      .attr('r', d => getPointRadius(d))
      .attr('fill', d => {
        if (selectedResidues.includes(d.residue)) return 'url(#pointGradientSelected)';
        return isInAllowedRegion(d.phi, d.psi) ? 'url(#pointGradientNormal)' : 'url(#pointGradientOutlier)';
      })
      .attr('stroke', d => selectedResidues.includes(d.residue) ? '#ffc107' : '#fff')
      .attr('stroke-width', d => selectedResidues.includes(d.residue) ? 2.5 : 1)
      .attr('opacity', d => selectedResidues.includes(d.residue) ? 1 : (isInAllowedRegion(d.phi, d.psi) ? 0.7 : 0.9))
      .style('cursor', 'pointer')
      .on('mouseover', function(event, d) {
        d3.select(this)
          .transition()
          .duration(200)
          .attr('r', getPointRadius(d) + 3)
          .attr('opacity', 1);

        if (tooltipRef.current) {
          const isOutlier = !isInAllowedRegion(d.phi, d.psi);
          d3.select(tooltipRef.current)
            .style('opacity', 1)
            .html(`
              <div style="font-weight: bold; margin-bottom: 5px; color: ${isOutlier ? '#ff6b6b' : '#4fc3f7'}">${d.residue}</div>
              <div>φ: ${d.phi.toFixed(1)}°</div>
              <div>ψ: ${d.psi.toFixed(1)}°</div>
              <div style="margin-top: 5px; font-size: 11px; color: ${isOutlier ? '#ff6b6b' : '#4bc0c0'}">
                ${isOutlier ? '⚠️ High-energy outlier' : '✅ Allowed region'}
              </div>
              ${selectedResidues.includes(d.residue) ? '<div style="color: #ffeb3b; font-size: 11px;">● Selected</div>' : ''}
            `)
            .style('left', (event.pageX + 10) + 'px')
            .style('top', (event.pageY - 10) + 'px');
        }
      })
      .on('mouseout', function(event, d) {
        d3.select(this)
          .transition()
          .duration(200)
          .attr('r', getPointRadius(d))
          .attr('opacity', selectedResidues.includes(d.residue) ? 1 : (isInAllowedRegion(d.phi, d.psi) ? 0.7 : 0.9));

        if (tooltipRef.current) {
          d3.select(tooltipRef.current)
            .style('opacity', 0);
        }
      })
      .on('click', function(event, d) {
        if (!onSelectionChange) return;
        const isOutlier = !isInAllowedRegion(d.phi, d.psi);
        if (!isOutlier) return;
        
        event.stopPropagation();
        if (selectedResidues.includes(d.residue)) {
          onSelectionChange(selectedResidues.filter(r => r !== d.residue));
        } else {
          if (event.shiftKey) {
            onSelectionChange([...selectedResidues, d.residue]);
          } else {
            onSelectionChange([d.residue]);
          }
        }
      });

    const brushG = g.append('g')
      .attr('class', 'brush');
    brushRef.current = brushG.node();

    const brush = d3.brush()
      .extent([[0, 0], [innerWidth, innerHeight]])
      .on('end', (event) => handleBrushEnd(event, data, xScale, yScale));

    brushG.call(brush);

    brushG.selectAll('.selection')
      .attr('fill', 'rgba(255, 82, 82, 0.15)')
      .attr('stroke', '#ff5252')
      .attr('stroke-width', 2)
      .attr('stroke-dasharray', '4,4');

    g.append('text')
      .attr('x', innerWidth / 2)
      .attr('y', -20)
      .attr('text-anchor', 'middle')
      .attr('fill', '#e0e0e0')
      .attr('font-size', '18px')
      .attr('font-weight', 'bold')
      .text('Ramachandran Plot');

    const instructions = g.append('g')
      .attr('transform', `translate(10, -10)`);
    
    instructions.append('text')
      .attr('fill', '#888')
      .attr('font-size', '11px')
      .text('🖱️ Drag to box-select outliers • Shift+click to multi-select • Click to toggle');

    const legend = g.append('g')
      .attr('transform', `translate(${innerWidth - 140}, 10)`);

    const legendItems = [
      { name: 'Allowed region', color: '#4fc3f7', isCircle: true },
      { name: 'High-energy outlier', color: '#ff5252', isCircle: true },
      { name: 'Selected', color: '#ffeb3b', isCircle: true }
    ];

    legendItems.forEach((item, i) => {
      const legendRow = legend.append('g')
        .attr('transform', `translate(0, ${i * 20})`);

      if (item.isCircle) {
        legendRow.append('circle')
          .attr('cx', 6)
          .attr('cy', 6)
          .attr('r', 5)
          .attr('fill', item.color)
          .attr('stroke', '#fff')
          .attr('stroke-width', 1);
      } else {
        legendRow.append('rect')
          .attr('width', 12)
          .attr('height', 12)
          .attr('fill', item.color)
          .attr('stroke', 'rgba(255,255,255,0.5)')
          .attr('rx', 2);
      }

      legendRow.append('text')
        .attr('x', 20)
        .attr('y', 10)
        .attr('fill', '#e0e0e0')
        .attr('font-size', '11px')
        .text(item.name);
    });

    svg.on('click', (event) => {
      if (event.target.tagName === 'svg' || event.target.tagName === 'rect' && event.target.getAttribute('class') !== 'selection') {
        if (onSelectionChange && !event.shiftKey) {
          onSelectionChange([]);
        }
      }
    });

  }, [data, width, height, preferredRegions, selectedResidues, onSelectionChange, getPointColor, getPointRadius, isInAllowedRegion, handleBrushEnd, frameIdx]);

  return (
    <div style={{ position: 'relative' }}>
      <svg 
        ref={svgRef} 
        width={width} 
        height={height} 
        style={{ 
          background: 'rgba(0,0,0,0.3)', 
          borderRadius: '12px', 
          boxShadow: '0 8px 32px rgba(0,0,0,0.3)' 
        }} 
      />
      <div 
        ref={tooltipRef}
        style={{
          position: 'fixed',
          opacity: 0,
          background: 'rgba(30, 30, 50, 0.95)',
          border: '1px solid rgba(255,255,255,0.2)',
          borderRadius: '8px',
          padding: '10px 14px',
          color: '#e0e0e0',
          fontSize: '12px',
          pointerEvents: 'none',
          zIndex: 1000,
          boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
          backdropFilter: 'blur(10px)',
          minWidth: '140px'
        }}
      />
    </div>
  );
};

export default RamachandranPlot;
