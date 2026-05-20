// High-performance canvas renderer for Schematic and PCB layouts

export class Renderer {
    constructor(canvas, app) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.app = app;
        
        // Scope trace buffer
        this.scopeHistory = [];
        this.maxScopeHistory = 200;
    }

    // --- MAIN RENDER ROUTINE ---
    draw(mode, editor) {
        const ctx = this.ctx;
        const width = this.canvas.width;
        const height = this.canvas.height;

        ctx.clearRect(0, 0, width, height);

        // Save view matrix for panning & zooming
        ctx.save();
        ctx.translate(editor.panX, editor.panY);
        ctx.scale(editor.zoom, editor.zoom);

        if (mode === 'schematic') {
            this.drawSchematicGrid(ctx, width, height, editor);
            this.drawSchematicWires(ctx, this.app.wires, editor);
            this.drawCurrentParticles(ctx, this.app.wires);
            this.drawFieldsAndWaves(ctx, this.app.components);
            this.drawSchematicComponents(ctx, this.app.components, editor);
            if (this.app.thermalView) this.drawThermalOverlay(ctx, this.app.components);
            this.drawSmokeParticles(ctx, this.app.components);
        } else {
            this.drawPcbBoard(ctx, width, height, editor);
            this.drawPcbRatsNest(ctx, this.app.pcbConnections);
            this.drawPcbTraces(ctx, this.app.pcbTraces, this.app.pcbVias || []);
            this.drawPcbComponents(ctx, this.app.components, editor);
            if (this.app.thermalView) this.drawThermalOverlay(ctx, this.app.components);
            this.drawSmokeParticles(ctx, this.app.components);

            // Draw active trace routing preview
            if (editor.activeTracePoints && editor.previewPoint) {
                this.drawTracePreview(ctx, editor.activeTracePoints, editor.previewPoint, editor.activeLayer);
            }
        }

        ctx.restore();

        // Draw HUD overlays (Spectrogram, Scope) in screen coordinates
        this.drawSpectrogramHUD();
        this.drawScopeHUD();
    }

    // --- SCHEMATIC DRAWING ---

    drawSchematicGrid(ctx, w, h, editor) {
        const grid = editor.gridSize;
        const viewMin = editor.screenToWorld(0, 0);
        const viewMax = editor.screenToWorld(this.canvas.width, this.canvas.height);

        const startX = Math.floor(viewMin.x / grid) * grid;
        const endX = Math.ceil(viewMax.x / grid) * grid;
        const startY = Math.floor(viewMin.y / grid) * grid;
        const endY = Math.ceil(viewMax.y / grid) * grid;

        ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
        for (let x = startX; x <= endX; x += grid) {
            for (let y = startY; y <= endY; y += grid) {
                ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
            }
        }
    }

    // Get the points for an orthogonal path connecting p1 and p2
    getOrthogonalPath(p1, p2) {
        const dx = Math.abs(p2.x - p1.x);
        const dy = Math.abs(p2.y - p1.y);
        
        if (dx > dy) {
            // Horizontal segment first, then vertical
            return [p1, { x: p2.x, y: p1.y }, p2];
        } else {
            // Vertical segment first, then horizontal
            return [p1, { x: p1.x, y: p2.y }, p2];
        }
    }

    drawSchematicWires(ctx, wires, editor) {
        wires.forEach((wire, index) => {
            const p1 = wire.from.comp.getPinCoords(wire.from.index);
            const p2 = wire.to.comp.getPinCoords(wire.to.index);
            const path = this.getOrthogonalPath(p1, p2);

            // Determine wire voltage for coloring
            const node = this.app.simulator.getNode(wire.from.comp.id, wire.from.pin.id);
            const voltage = node ? node.voltage : 0;
            
            // Set voltage color
            let glowColor = 'rgba(139, 155, 180, 0.3)'; // gray-blue default
            let wireColor = '#53647c';
            
            if (voltage > 0.5) {
                // High positive voltage (Red-orange glow)
                const factor = Math.min(1.0, voltage / 9.0);
                wireColor = `rgb(${150 + factor * 105}, 40, 60)`;
                glowColor = `rgba(255, 50, 80, ${0.1 + factor * 0.4})`;
            } else if (voltage < -0.5) {
                // Negative voltage (Blue glow)
                const factor = Math.min(1.0, -voltage / 9.0);
                wireColor = `rgb(50, 100, ${150 + factor * 105})`;
                glowColor = `rgba(0, 200, 255, ${0.1 + factor * 0.4})`;
            } else if (node && node.pins.some(p => p.comp.type === 'Ground')) {
                // Ground connection (dark solid teal-gray)
                wireColor = '#2d3748';
                glowColor = 'rgba(45, 55, 72, 0.2)';
            }

            // Draw Wire Glow
            ctx.save();
            ctx.strokeStyle = glowColor;
            ctx.lineWidth = editor.hoveredWire === index ? 8 : 5;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(path[0].x, path[0].y);
            ctx.lineTo(path[1].x, path[1].y);
            ctx.lineTo(path[2].x, path[2].y);
            ctx.stroke();

            // Draw Core Wire
            ctx.strokeStyle = wireColor;
            ctx.lineWidth = editor.hoveredWire === index ? 3 : 2;
            ctx.stroke();
            ctx.restore();
        });
    }

    drawCurrentParticles(ctx, wires) {
        const time = this.app.simulator.time;
        
        wires.forEach(wire => {
            const p1 = wire.from.comp.getPinCoords(wire.from.index);
            const p2 = wire.to.comp.getPinCoords(wire.to.index);
            const path = this.getOrthogonalPath(p1, p2);

            const node = this.app.simulator.getNode(wire.from.comp.id, wire.from.pin.id);
            if (!node) return;

            // Find current flowing through this branch from components
            let current = 0;
            // Lookup current of the components attached to the wire end pins
            const c1 = wire.from.comp;
            const c2 = wire.to.comp;
            
            if (c1.state && c1.state.current !== undefined) current = c1.state.current;
            else if (c2.state && c2.state.current !== undefined) current = -c2.state.current;

            const absI = Math.abs(current);
            if (absI < 0.001) return; // Very low current, no particles

            // Direction: positive voltage to negative
            const v1 = this.app.simulator.getVoltage(c1.id, wire.from.pin.id);
            const v2 = this.app.simulator.getVoltage(c2.id, wire.to.pin.id);
            const flowDirection = v1 > v2 ? 1 : -1;

            // Particle flow speed proportional to current
            const speed = Math.min(250, absI * 200); // pixels per sec
            const particleSpacing = 60; // distance between particles in pixels
            
            // Draw particles along orthogonal path segments
            ctx.save();
            ctx.fillStyle = '#ffffff';
            ctx.shadowColor = '#00f0ff';
            ctx.shadowBlur = 6;

            // Calculate segments
            const segments = [
                { pStart: path[0], pEnd: path[1] },
                { pStart: path[1], pEnd: path[2] }
            ];

            let totalLength = 0;
            segments.forEach(seg => {
                seg.dx = seg.pEnd.x - seg.pStart.x;
                seg.dy = seg.pEnd.y - seg.pStart.y;
                seg.length = Math.hypot(seg.dx, seg.dy);
                totalLength += seg.length;
            });

            // Populate and offset particles along wire
            const offset = (time * speed * flowDirection) % particleSpacing;
            
            for (let d = offset; d < totalLength; d += particleSpacing) {
                const particleDist = flowDirection === 1 ? d : totalLength - d;
                
                // Find which segment this distance falls in
                let currentDist = 0;
                let particlePos = null;

                for (const seg of segments) {
                    if (particleDist >= currentDist && particleDist <= currentDist + seg.length) {
                        const segDist = particleDist - currentDist;
                        const ratio = segDist / seg.length;
                        particlePos = {
                            x: seg.pStart.x + seg.dx * ratio,
                            y: seg.pStart.y + seg.dy * ratio
                        };
                        break;
                    }
                    currentDist += seg.length;
                }

                if (particlePos) {
                    ctx.beginPath();
                    ctx.arc(particlePos.x, particlePos.y, 2.5, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            ctx.restore();
        });
    }

    drawFieldsAndWaves(ctx, components) {
        const time = this.app.simulator.time;

        components.forEach(comp => {
            // 1. Magnetic Field line rendering for Inductors
            if (comp.type === 'Inductor' && comp.state.magneticField > 0.05) {
                const bField = comp.state.magneticField;
                const activePulse = (time * 5) % 1;
                
                ctx.save();
                ctx.strokeStyle = `rgba(192, 132, 252, ${Math.min(0.6, bField * 0.4)})`;
                ctx.lineWidth = 1.5;
                ctx.setLineDash([4, 6]);

                const loops = Math.min(4, Math.ceil(bField * 3));
                for (let i = 1; i <= loops; i++) {
                    const radiusX = 25 * i + activePulse * 10;
                    const radiusY = 12 * i + activePulse * 5;
                    ctx.beginPath();
                    // Draw magnetic field ellipse loops around the inductor
                    ctx.ellipse(comp.x, comp.y, radiusX, radiusY, (comp.rotation * Math.PI)/180, 0, Math.PI * 2);
                    ctx.stroke();
                }
                ctx.restore();
            }

            // 2. Wireless (RF) concentric waves from Transmitters
            if (comp.type === 'Transmitter' && comp.state.active) {
                const txPower = comp.properties.power;
                const waveSpread = (time * 80) % 200; // concentric rings expand outwards
                
                ctx.save();
                ctx.strokeStyle = 'rgba(0, 240, 255, 0.4)';
                ctx.lineWidth = 1.5;
                
                const rings = 3;
                for (let r = 0; r < rings; r++) {
                    const radius = (waveSpread + r * 66) % 200;
                    const alpha = Math.max(0, 1 - radius / 200) * (txPower / 500);
                    ctx.strokeStyle = `rgba(0, 240, 255, ${alpha * 0.5})`;
                    ctx.beginPath();
                    ctx.arc(comp.x, comp.y, radius, 0, Math.PI * 2);
                    ctx.stroke();
                }
                ctx.restore();
            }

            // 3. Wireless Jammer visual noise wave interference patterns (crimson jagged pulses)
            if (comp.type === 'Jammer' && comp.state.active) {
                const power = comp.properties.power;
                const maxRange = 180;
                const spread = (time * 120) % maxRange;

                ctx.save();
                ctx.strokeStyle = 'rgba(255, 51, 102, 0.6)';
                ctx.lineWidth = 2.0;

                const noiseRings = 2;
                for (let r = 0; r < noiseRings; r++) {
                    const radius = (spread + r * (maxRange / noiseRings)) % maxRange;
                    const alpha = Math.max(0, 1 - radius / maxRange) * (power / 500);
                    ctx.strokeStyle = `rgba(255, 51, 102, ${alpha * 0.7})`;
                    
                    // Draw a jagged/noisy circle
                    ctx.beginPath();
                    const segments = 24;
                    for (let s = 0; s <= segments; s++) {
                        const angle = (s / segments) * Math.PI * 2;
                        // Inject random high frequency noise onto the radius
                        const noiseVal = 6 * Math.sin(angle * 16 + time * 20) * Math.random();
                        const rWithNoise = radius + noiseVal;
                        const rx = comp.x + Math.cos(angle) * rWithNoise;
                        const ry = comp.y + Math.sin(angle) * rWithNoise;
                        if (s === 0) ctx.moveTo(rx, ry);
                        else ctx.lineTo(rx, ry);
                    }
                    ctx.stroke();
                }
                ctx.restore();
            }
        });
    }

    drawSchematicComponents(ctx, components, editor) {
        components.forEach(comp => {
            ctx.save();
            ctx.translate(comp.x, comp.y);
            ctx.rotate((comp.rotation * Math.PI) / 180);

            // Draw component body & schematic outline
            const isSelected = editor.selectedComponent === comp;
            this.drawComponentSymbol(ctx, comp, isSelected);

            // Draw terminal pin dots
            ctx.fillStyle = '#00f0ff';
            ctx.strokeStyle = '#06080c';
            ctx.lineWidth = 1.5;
            comp.pins.forEach((pin, index) => {
                const isHovered = editor.hoveredPin && 
                                  editor.hoveredPin.comp === comp && 
                                  editor.hoveredPin.index === index;
                ctx.beginPath();
                ctx.arc(pin.relX, pin.relY, isHovered ? 4.5 : 3.0, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            });

            ctx.restore();
        });
    }

    // Individual Vector Drawing routines for component symbols
    drawComponentSymbol(ctx, comp, isSelected) {
        ctx.strokeStyle = isSelected ? '#00f0ff' : '#f0f4f9';
        ctx.lineWidth = 2.0;
        ctx.lineJoin = 'miter';
        ctx.lineCap = 'square';
        
        if (isSelected) {
            ctx.shadowColor = 'rgba(0, 240, 255, 0.4)';
            ctx.shadowBlur = 10;
        }

        switch (comp.type) {
            case 'Resistor':
                ctx.beginPath();
                ctx.moveTo(-30, 0);
                ctx.lineTo(-16, 0);
                // zig zag
                ctx.lineTo(-12, -6);
                ctx.lineTo(-6, 6);
                ctx.lineTo(0, -6);
                ctx.lineTo(6, 6);
                ctx.lineTo(12, -6);
                ctx.lineTo(16, 0);
                ctx.lineTo(30, 0);
                ctx.stroke();
                break;

            case 'Capacitor':
                ctx.beginPath();
                // Left lead
                ctx.moveTo(-20, 0);
                ctx.lineTo(-4, 0);
                ctx.moveTo(-4, -10);
                ctx.lineTo(-4, 10);
                
                // Right plate & lead
                ctx.moveTo(4, -10);
                ctx.lineTo(4, 10);
                ctx.moveTo(4, 0);
                ctx.lineTo(20, 0);
                ctx.stroke();
                break;

            case 'Inductor':
                ctx.beginPath();
                ctx.moveTo(-20, 0);
                ctx.lineTo(-14, 0);
                // 3 loops
                for (let i = 0; i < 3; i++) {
                    const cx = -9 + i * 9;
                    ctx.arc(cx, 0, 4.5, Math.PI, 0, false);
                }
                ctx.moveTo(13, 0);
                ctx.lineTo(20, 0);
                ctx.stroke();
                break;

            case 'Potentiometer':
                // Box body
                ctx.strokeRect(-15, -6, 30, 12);
                ctx.beginPath();
                // leads
                ctx.moveTo(-20, -10);
                ctx.lineTo(-15, 0);
                ctx.moveTo(20, -10);
                ctx.lineTo(15, 0);
                // wiper arrow
                ctx.moveTo(0, 15);
                ctx.lineTo(0, 8);
                ctx.lineTo(-3, 8);
                ctx.moveTo(0, 8);
                ctx.lineTo(3, 8);
                ctx.stroke();
                break;

            case 'Battery':
                ctx.beginPath();
                ctx.moveTo(-20, 0);
                ctx.lineTo(-4, 0);
                // short cathode plate (thick)
                ctx.lineWidth = 3.5;
                ctx.moveTo(-4, -6);
                ctx.lineTo(-4, 6);
                ctx.stroke();
                
                // long anode plate (thin)
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(4, -12);
                ctx.lineTo(4, 12);
                ctx.moveTo(4, 0);
                ctx.lineTo(20, 0);
                ctx.stroke();

                // Pluses and minuses
                ctx.fillStyle = '#8b9bb4';
                ctx.font = '10px sans-serif';
                ctx.fillText('-', -14, -8);
                ctx.fillText('+', 8, -8);
                break;

            case 'Ground':
                ctx.beginPath();
                ctx.moveTo(0, -20);
                ctx.lineTo(0, 0);
                // horizontal plates decreasing size
                ctx.moveTo(-12, 0);
                ctx.lineTo(12, 0);
                ctx.moveTo(-7, 5);
                ctx.lineTo(7, 5);
                ctx.moveTo(-3, 10);
                ctx.lineTo(3, 10);
                ctx.stroke();
                break;

            case 'Switch':
                ctx.beginPath();
                ctx.moveTo(-20, 0);
                ctx.lineTo(-10, 0);
                // contacts
                ctx.arc(-8, 0, 2, 0, Math.PI * 2);
                ctx.moveTo(8, 0);
                ctx.lineTo(20, 0);
                ctx.arc(8, 0, 2, 0, Math.PI * 2);
                ctx.stroke();

                // switch lever
                ctx.beginPath();
                ctx.moveTo(-8, 0);
                if (comp.properties.isOpen) {
                    ctx.lineTo(6, -10); // open lever
                } else {
                    ctx.lineTo(8, 0);   // closed lever
                }
                ctx.stroke();
                break;

            case 'LED':
                // Triangle
                ctx.beginPath();
                ctx.moveTo(-10, -10);
                ctx.lineTo(-10, 10);
                ctx.lineTo(8, 0);
                ctx.closePath();
                ctx.stroke();
                
                // Plate line
                ctx.beginPath();
                ctx.moveTo(8, -10);
                ctx.lineTo(8, 10);
                ctx.moveTo(-20, 0);
                ctx.lineTo(-10, 0);
                ctx.moveTo(8, 0);
                ctx.lineTo(20, 0);
                
                // Glow arrows
                ctx.moveTo(-2, -12);
                ctx.lineTo(4, -18);
                ctx.moveTo(3, -13);
                ctx.lineTo(9, -19);
                ctx.stroke();
                
                // Draw glowing aura if LED is active
                if (comp.state.brightness > 0.05) {
                    ctx.save();
                    const color = comp.properties.glowColor || '#39ff14';
                    const radGlow = ctx.createRadialGradient(0, 0, 2, 0, 0, 25);
                    radGlow.addColorStop(0, color);
                    radGlow.addColorStop(0.3, color);
                    radGlow.addColorStop(1, 'rgba(0,0,0,0)');
                    ctx.fillStyle = radGlow;
                    ctx.beginPath();
                    ctx.arc(0, 0, 25, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.restore();
                }
                break;

            case 'Transistor':
                ctx.beginPath();
                // Base line
                ctx.moveTo(-8, -12);
                ctx.lineTo(-8, 12);
                // base terminal
                ctx.moveTo(-20, 0);
                ctx.lineTo(-8, 0);

                // Collector branch
                ctx.moveTo(-8, -4);
                ctx.lineTo(8, -16);
                ctx.lineTo(20, -16);
                ctx.lineTo(20, -20); // Pin C

                // Emitter branch
                ctx.moveTo(-8, 4);
                ctx.lineTo(8, 16);
                ctx.lineTo(20, 16);
                ctx.lineTo(20, 20); // Pin E
                ctx.stroke();

                // Emitter arrow outline
                ctx.fillStyle = isSelected ? '#00f0ff' : '#f0f4f9';
                ctx.beginPath();
                ctx.moveTo(2, 11);
                ctx.lineTo(8, 16);
                ctx.lineTo(4, 17);
                ctx.closePath();
                ctx.fill();

                // Circle outline
                ctx.beginPath();
                ctx.arc(4, 0, 18, 0, Math.PI * 2);
                ctx.stroke();
                break;

            case 'Transmitter':
                ctx.strokeRect(-18, -12, 36, 24);
                // Draw antenna symbol
                ctx.beginPath();
                ctx.moveTo(6, -12);
                ctx.lineTo(6, -24);
                ctx.lineTo(1, -29);
                ctx.lineTo(11, -29);
                ctx.closePath();
                ctx.stroke();
                ctx.fillStyle = isSelected ? '#00f0ff' : '#f0f4f9';
                ctx.fillText("TX", -12, 4);
                break;

            case 'Receiver':
                ctx.strokeRect(-18, -12, 36, 24);
                ctx.beginPath();
                ctx.moveTo(6, -12);
                ctx.lineTo(6, -24);
                ctx.lineTo(1, -29);
                ctx.lineTo(11, -29);
                ctx.closePath();
                ctx.stroke();
                ctx.fillStyle = isSelected ? '#00f0ff' : '#f0f4f9';
                ctx.fillText("RX", -12, 4);
                break;

            case 'Jammer':
                ctx.strokeStyle = isSelected ? '#00f0ff' : '#ff3366';
                ctx.strokeRect(-18, -12, 36, 24);
                ctx.beginPath();
                ctx.moveTo(6, -12);
                ctx.lineTo(6, -24);
                ctx.lineTo(3, -27);
                ctx.lineTo(9, -23);
                ctx.lineTo(6, -24);
                ctx.stroke();
                ctx.fillStyle = ctx.strokeStyle;
                ctx.fillText("JAM", -14, 4);
                break;

            case 'Transformer':
                ctx.beginPath();
                // Primary coils
                ctx.moveTo(-20, -20);
                ctx.lineTo(-12, -20);
                for (let i = 0; i < 3; i++) {
                    ctx.arc(-12, -10 + i * 10, 5, -Math.PI/2, Math.PI/2, true);
                }
                ctx.lineTo(-20, 20);

                // Core lines
                ctx.moveTo(-3, -16); ctx.lineTo(-3, 16);
                ctx.moveTo(3, -16);  ctx.lineTo(3, 16);

                // Secondary coils
                ctx.moveTo(20, -20);
                ctx.lineTo(12, -20);
                for (let i = 0; i < 3; i++) {
                    ctx.arc(12, -10 + i * 10, 5, -Math.PI/2, Math.PI/2, false);
                }
                ctx.lineTo(20, 20);
                ctx.stroke();
                break;

            case 'ReedSwitch':
                ctx.strokeRect(-16, -6, 32, 12); // glass body
                ctx.beginPath();
                ctx.moveTo(-30, 0);
                ctx.lineTo(-12, 0); // lead A
                ctx.moveTo(30, 0);
                ctx.lineTo(12, 0);  // lead B
                ctx.stroke();

                // Contacts inside glass
                ctx.beginPath();
                ctx.moveTo(-12, 0);
                if (comp.properties.isOpen) {
                    ctx.lineTo(0, -3); // open angled contact
                } else {
                    ctx.lineTo(6, 0);  // closed straight contact
                }
                ctx.moveTo(12, 0);
                ctx.lineTo(-2, 0);
                ctx.stroke();
                break;

            case 'AND':
                ctx.beginPath();
                ctx.moveTo(-20, -10); ctx.lineTo(-10, -10);
                ctx.moveTo(-20, 10);  ctx.lineTo(-10, 10);
                ctx.moveTo(16, 0);    ctx.lineTo(20, 0);
                
                // AND shape (straight back, rounded front)
                ctx.moveTo(-10, -16);
                ctx.lineTo(0, -16);
                ctx.arc(0, 0, 16, -Math.PI/2, Math.PI/2, false);
                ctx.lineTo(-10, 16);
                ctx.closePath();
                ctx.stroke();
                break;

            case 'OR':
                ctx.beginPath();
                ctx.moveTo(-20, -10); ctx.lineTo(-7, -10);
                ctx.moveTo(-20, 10);  ctx.lineTo(-7, 10);
                ctx.moveTo(16, 0);    ctx.lineTo(20, 0);
                
                // OR shape (curved back and pointed front)
                ctx.moveTo(-10, -16);
                ctx.quadraticCurveTo(0, -15, 16, 0);
                ctx.quadraticCurveTo(0, 15, -10, 16);
                ctx.quadraticCurveTo(-4, 0, -10, -16);
                ctx.stroke();
                break;

            case 'NOT':
                ctx.beginPath();
                ctx.moveTo(-20, 0); ctx.lineTo(-10, 0);
                ctx.moveTo(12, 0);  ctx.lineTo(20, 0);
                
                // Triangle
                ctx.moveTo(-10, -12);
                ctx.lineTo(-10, 12);
                ctx.lineTo(8, 0);
                ctx.closePath();
                ctx.stroke();
                
                // Bubble circle on output
                ctx.beginPath();
                ctx.arc(10, 0, 2, 0, Math.PI * 2);
                ctx.stroke();
                break;

            case 'Timer555': {
                // DIP-8 IC body
                ctx.strokeRect(-36, -28, 72, 56);
                // Notch indicator (pin 1 side)
                ctx.beginPath();
                ctx.arc(-36, 0, 5, -Math.PI/2, Math.PI/2, true);
                ctx.stroke();
                // Label
                ctx.fillStyle = isSelected ? '#00f0ff' : '#f0f4f9';
                ctx.font = 'bold 10px "Outfit", sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('555', 0, -8);
                ctx.font = '8px "Outfit", sans-serif';
                ctx.fillStyle = isSelected ? '#00f0ff' : '#8b9bb4';
                // Pin stubs and labels inside body
                const pins555L = [['GND','1',-24,24],['TRIG','2',-24,8],['THRESH','6',-24,-8],['DISCH','7',-24,-24]];
                const pins555R = [['OUT','3',24,24],['RST','4',24,8],['CTRL','5',24,-8],['VCC','8',24,-24]];
                pins555L.forEach(([lbl,,, y]) => {
                    ctx.textAlign = 'left';
                    ctx.fillText(lbl, -32, y + 3);
                });
                pins555R.forEach(([lbl,,, y]) => {
                    ctx.textAlign = 'right';
                    ctx.fillText(lbl, 32, y + 3);
                });
                // Show output state
                if (comp.state.latch) {
                    ctx.save();
                    ctx.fillStyle = 'rgba(57,255,20,0.25)';
                    ctx.beginPath();
                    ctx.arc(12, 24, 8, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.restore();
                }
                break;
            }

            case 'Counter4017': {
                // DIP-16 IC body
                ctx.strokeRect(-46, -36, 92, 72);
                ctx.beginPath();
                ctx.arc(-46, 0, 5, -Math.PI/2, Math.PI/2, true);
                ctx.stroke();
                // Label
                ctx.fillStyle = isSelected ? '#00f0ff' : '#f0f4f9';
                ctx.font = 'bold 9px "Outfit", sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('4017', 0, -18);
                ctx.font = '7px "Outfit", sans-serif';
                ctx.fillStyle = isSelected ? '#00f0ff' : '#8b9bb4';
                // Active Q output highlight
                const count = comp.state.count || 0;
                const qLabels = ['Q0','Q1','Q2','Q3','Q4','Q5','Q6','Q7'];
                const qYRight = [-20,-10,0,10,20];
                const qYLeft  = [30,20,10];
                // Highlight active output
                ['q0','q1','q2','q3','q4'].forEach((_, i) => {
                    if (count === i) {
                        ctx.save();
                        ctx.fillStyle = 'rgba(192,132,252,0.3)';
                        ctx.fillRect(0, qYRight[i] - 6, 46, 12);
                        ctx.restore();
                    }
                });
                ctx.textAlign = 'center';
                ctx.fillText(`Q${count}`, 0, -5);
                ctx.fillText('STEP', 0, 6);
                break;
            }
        }

        // Draw component name labels
        ctx.shadowBlur = 0; // reset shadow
        ctx.fillStyle = isSelected ? '#00f0ff' : '#8b9bb4';
        ctx.font = '10px "Outfit", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(comp.name, 0, 28);
    }

    // --- PCB VIEW RENDERING ---

    drawPcbBoard(ctx, w, h, editor) {
        // Draw green PCB base background
        const margin = 2000; // infinite PCB sheet
        ctx.fillStyle = '#06130b'; // dark matte green
        ctx.fillRect(-margin, -margin, margin * 2, margin * 2);

        // Draw fine grid dots
        ctx.fillStyle = 'rgba(57, 255, 20, 0.04)'; // faint neon green grid dots
        const grid = editor.gridSize;
        const viewMin = editor.screenToWorld(0, 0);
        const viewMax = editor.screenToWorld(this.canvas.width, this.canvas.height);

        const startX = Math.floor(viewMin.x / grid) * grid;
        const endX = Math.ceil(viewMax.x / grid) * grid;
        const startY = Math.floor(viewMin.y / grid) * grid;
        const endY = Math.ceil(viewMax.y / grid) * grid;

        for (let x = startX; x <= endX; x += grid) {
            for (let y = startY; y <= endY; y += grid) {
                ctx.fillRect(x, y, 1, 1);
            }
        }
    }

    drawPcbRatsNest(ctx, pcbConnections) {
        ctx.save();
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.5)'; // Orange elastic lines
        ctx.lineWidth = 1.0;
        ctx.setLineDash([3, 4]);

        pcbConnections.forEach((connInfo) => {
            if (connInfo.unroutedPairs) {
                connInfo.unroutedPairs.forEach(pair => {
                    const c1 = this.app.components.find(c => c.id === pair.from.compId);
                    const c2 = this.app.components.find(c => c.id === pair.to.compId);
                    if (c1 && c2) {
                        const p1 = c1.getPadCoords(pair.from.padId);
                        const p2 = c2.getPadCoords(pair.to.padId);
                        ctx.beginPath();
                        ctx.moveTo(p1.x, p1.y);
                        ctx.lineTo(p2.x, p2.y);
                        ctx.stroke();
                    }
                });
            }
        });
        ctx.restore();
    }

    drawPcbTraces(ctx, traces, vias) {
        // Bottom layer first (rendered under top)
        const bottomTraces = (traces || []).filter(t => t.layer === 'bottom');
        const topTraces    = (traces || []).filter(t => t.layer !== 'bottom');

        this._renderTraceGroup(ctx, bottomTraces, '#3b82f6', 'rgba(59,130,246,0.35)');
        this._renderTraceGroup(ctx, topTraces,    '#ef4444', 'rgba(239,68,68,0.35)');

        // Draw vias (gold plated through-holes)
        (vias || []).forEach(via => {
            ctx.save();
            ctx.fillStyle = '#fbbf24';
            ctx.strokeStyle = 'rgba(255,255,255,0.8)';
            ctx.lineWidth = 1.2;
            ctx.shadowColor = 'rgba(251,191,36,0.6)';
            ctx.shadowBlur = 6;
            ctx.beginPath();
            ctx.arc(via.x, via.y, 5.5, 0, Math.PI * 2);
            ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#000';
            ctx.shadowBlur = 0;
            ctx.beginPath();
            ctx.arc(via.x, via.y, 2.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        });
    }

    _renderTraceGroup(ctx, traces, color, shadowColor) {
        if (!traces.length) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.shadowColor = shadowColor;
        ctx.shadowBlur = 5;
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        traces.forEach(trace => {
            if (trace.points.length < 2) return;
            ctx.beginPath();
            ctx.moveTo(trace.points[0].x, trace.points[0].y);
            for (let i = 1; i < trace.points.length; i++) ctx.lineTo(trace.points[i].x, trace.points[i].y);
            ctx.stroke();
        });
        ctx.restore();
    }

    drawTracePreview(ctx, points, mousePt, activeLayer) {
        const color = activeLayer === 'bottom' ? 'rgba(59,130,246,0.7)' : 'rgba(239,68,68,0.7)';
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([2, 2]);

        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
        // Orthogonal corner snap layout to mouse pointer
        const lastPt = points[points.length - 1];
        const dx = Math.abs(mousePt.x - lastPt.x);
        const dy = Math.abs(mousePt.y - lastPt.y);
        if (dx > dy) ctx.lineTo(mousePt.x, lastPt.y);
        else         ctx.lineTo(lastPt.x, mousePt.y);
        ctx.lineTo(mousePt.x, mousePt.y);
        ctx.stroke();
        ctx.restore();
    }

    drawPcbComponents(ctx, components, editor) {
        components.forEach(comp => {
            ctx.save();
            ctx.translate(comp.x, comp.y);
            ctx.rotate((comp.rotation * Math.PI) / 180);

            const isSelected = editor.selectedComponent === comp;
            
            // Draw Footprint silkscreen (white outlines)
            ctx.strokeStyle = isSelected ? '#00f0ff' : 'rgba(255, 255, 255, 0.6)';
            ctx.lineWidth = 1.2;
            
            comp.footprint.silkscreen.forEach(draw => {
                if (draw.shape === 'rect') {
                    ctx.strokeRect(draw.relX, draw.relY, draw.w, draw.h);
                } else if (draw.shape === 'circle') {
                    ctx.beginPath();
                    ctx.arc(draw.relX, draw.relY, draw.r, 0, Math.PI * 2);
                    ctx.stroke();
                } else if (draw.shape === 'line') {
                    ctx.beginPath();
                    ctx.moveTo(draw.relX1, draw.relY1);
                    ctx.lineTo(draw.relX2, draw.relY2);
                    ctx.stroke();
                }
            });

            // Draw component reference designator
            ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
            ctx.font = '7px Courier New';
            ctx.textAlign = 'center';
            ctx.fillText(comp.name, 0, -comp.footprint.height/2 - 3);

            // Draw solder pads
            comp.footprint.pads.forEach(pad => {
                const isHovered = editor.hoveredPad && 
                                  editor.hoveredPad.comp === comp && 
                                  editor.hoveredPad.pad.id === pad.id;
                
                // Pad core metal (gold plating / copper)
                ctx.fillStyle = isHovered ? '#00f0ff' : '#d97706'; // copper gold color
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 1.0;
                
                ctx.beginPath();
                ctx.arc(pad.relX, pad.relY, pad.diameter/2, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();

                // Drill hole in center
                ctx.fillStyle = '#06130b'; // dark inner hole
                ctx.beginPath();
                ctx.arc(pad.relX, pad.relY, pad.diameter/4, 0, Math.PI * 2);
                ctx.fill();
            });

            ctx.restore();
        });
    }

    // --- HUD OVERLAYS ---

    drawSpectrogramHUD() {
        const hudCanvas = document.getElementById('spectrogram-canvas');
        if (!hudCanvas) return;
        const ctx = hudCanvas.getContext('2d');
        const w = hudCanvas.width = hudCanvas.parentElement.clientWidth;
        const h = hudCanvas.height = hudCanvas.parentElement.clientHeight - 15;

        // Draw background
        ctx.fillStyle = '#030508';
        ctx.fillRect(0, 0, w, h);

        const data = this.app.simulator.spectrogramData;
        const step = w / data.length;

        // Draw signal frequency line
        ctx.strokeStyle = '#00f0ff';
        ctx.shadowColor = '#00f0ff';
        ctx.shadowBlur = 4;
        ctx.lineWidth = 1.5;
        
        ctx.beginPath();
        for (let i = 0; i < data.length; i++) {
            const val = data[i];
            // Y position based on power level
            const y = h - (val * (h - 20)) - 10;
            const x = i * step;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.shadowBlur = 0; // reset

        // Fill color under RF signal curve
        ctx.fillStyle = 'rgba(0, 240, 255, 0.05)';
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fill();
    }

    drawScopeHUD() {
        const hudCanvas = document.getElementById('scope-canvas');
        if (!hudCanvas) return;
        const ctx = hudCanvas.getContext('2d');
        const w = hudCanvas.width = hudCanvas.parentElement.clientWidth;
        const h = hudCanvas.height = hudCanvas.parentElement.clientHeight;

        ctx.fillStyle = '#030508';
        ctx.fillRect(0, 0, w, h);

        // Draw grid lines on Scope
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
        ctx.lineWidth = 1;
        for (let x = 0; x < w; x += 30) {
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        }
        for (let y = 0; y < h; y += 30) {
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        }

        // Fetch voltage of selected component/pin
        let currentV = 0;
        const selected = this.app.selectedComponent;
        if (selected) {
            // Grab voltage across its primary terminals
            if (selected.pins.length > 0) {
                const node = this.app.simulator.getNode(selected.id, selected.pins[0].id);
                if (node) currentV = node.voltage;
            }
        }

        // Add voltage to history rolling buffer
        this.scopeHistory.push(currentV);
        if (this.scopeHistory.length > this.maxScopeHistory) {
            this.scopeHistory.shift();
        }

        if (this.scopeHistory.length < 2) return;

        // Draw scope waveform trace
        ctx.strokeStyle = '#39ff14'; // neon green trace
        ctx.shadowColor = '#39ff14';
        ctx.shadowBlur = 5;
        ctx.lineWidth = 2.0;

        ctx.beginPath();
        const step = w / this.maxScopeHistory;
        
        // Scale voltage: center of scope is 0V. Height represents +/- 12V.
        const centerOffset = h / 2;
        const scaleY = (h - 20) / 24.0; // +/- 12V range

        for (let i = 0; i < this.scopeHistory.length; i++) {
            const v = this.scopeHistory[i];
            const x = i * step;
            const y = centerOffset - v * scaleY;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Display digital numeric voltage value in HUD
        ctx.fillStyle = '#39ff14';
        ctx.font = '10px "JetBrains Mono", Courier New';
        ctx.textAlign = 'right';
        ctx.fillText(`${currentV.toFixed(2)}V`, w - 10, 20);
    }

    // --- THERMAL HEATMAP OVERLAY ---
    drawThermalOverlay(ctx, components) {
        components.forEach(comp => {
            const temp = comp.state.temperature || 20;
            if (temp <= 26) return;

            const t = Math.min(1.0, (temp - 20) / 130); // normalised 0..1 over 20-150°C

            // Black-body palette: blue -> purple -> orange -> yellow-white
            let r, g, b;
            if (t < 0.33) {
                const f = t / 0.33;
                r = Math.floor(f * 200); g = 0; b = Math.floor(255 - f * 80);
            } else if (t < 0.66) {
                const f = (t - 0.33) / 0.33;
                r = Math.floor(200 + f * 55); g = Math.floor(f * 110); b = Math.floor(175 - f * 175);
            } else {
                const f = (t - 0.66) / 0.34;
                r = 255; g = Math.floor(110 + f * 145); b = Math.floor(f * 200);
            }

            const alpha = Math.min(0.88, 0.2 + t * 0.7);

            ctx.save();
            ctx.translate(comp.x, comp.y);
            const radius = 35 + t * 20;
            const grd = ctx.createRadialGradient(0, 0, 2, 0, 0, radius);
            grd.addColorStop(0,   `rgba(${r},${g},${b},${alpha})`);
            grd.addColorStop(0.5, `rgba(${r},${g},${b},${alpha * 0.5})`);
            grd.addColorStop(1,   `rgba(${r},${g},${b},0)`);
            ctx.fillStyle = grd;
            ctx.beginPath();
            ctx.arc(0, 0, radius, 0, Math.PI * 2);
            ctx.fill();

            // Temperature readout label
            ctx.fillStyle = `rgba(${r},${g},${b},0.9)`;
            ctx.font = 'bold 9px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(`${Math.round(temp)}°C`, 0, -radius + 10);

            // Blown indicator
            if (comp.state.blown) {
                ctx.strokeStyle = '#ff3366';
                ctx.lineWidth = 2;
                ctx.setLineDash([3, 3]);
                ctx.strokeRect(-20, -14, 40, 28);
                ctx.setLineDash([]);
                ctx.fillStyle = 'rgba(255,51,102,0.8)';
                ctx.font = 'bold 8px "Outfit", sans-serif';
                ctx.fillText('BLOWN', 0, 6);
            }
            ctx.restore();
        });
    }

    // --- SMOKE PARTICLE SYSTEM ---
    drawSmokeParticles(ctx, components) {
        const particles = this.app.simulator.smokeParticles;

        // Age and remove dead particles (iterate backwards to splice safely)
        for (let i = particles.length - 1; i >= 0; i--) {
            const p = particles[i];
            p.age++;
            p.vx += (Math.random() - 0.5) * 0.25; // horizontal drift
            if (p.age > p.maxAge) { particles.splice(i, 1); }
        }

        // Continuously emit from blown components
        components.forEach(comp => {
            if (comp.state.blown && Math.random() < 0.18) {
                particles.push({
                    compId:  comp.id,
                    offsetX: (Math.random() - 0.5) * 20,
                    offsetY: (Math.random() - 0.5) * 10,
                    vx: (Math.random() - 0.5) * 0.8,
                    vy: -0.6 - Math.random() * 1.2,
                    age: 0,
                    maxAge: 55 + Math.random() * 35,
                    size: 3 + Math.random() * 5
                });
            }
        });

        // Render all particles
        particles.forEach(p => {
            const comp = components.find(c => c.id === p.compId);
            if (!comp) return;

            const life = p.age / p.maxAge;              // 0=fresh, 1=dead
            const alpha = (1 - life) * 0.65;
            const gray  = Math.floor(120 + life * 110); // darkens as it rises
            const size  = p.size * (1 + life * 2.2);   // grows as it disperses

            const px = comp.x + p.offsetX + p.vx * p.age;
            const py = comp.y + p.offsetY + p.vy * p.age - p.age * 0.4;

            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.fillStyle = `rgb(${gray},${gray},${gray})`;
            ctx.beginPath();
            ctx.arc(px, py, size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        });
    }
}
