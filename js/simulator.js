// Circuit Simulation Engine

export class Simulator {
    constructor() {
        this.nodes = [];           // Array of nodes: { id, pins: [{comp, pinId}], voltage, nextVoltage, isFixed, conductance }
        this.pinToNodeMap = new Map(); // Key: "compID_pinID", Value: node
        this.dt = 0.01;            // Simulation time step
        this.time = 0;             // Cumulative simulation time
        this.spectrogramData = new Float32Array(128); // Spectrogram state
        this.smokeParticles = []; // { compId, offsetX, offsetY, vx, vy, age, maxAge, size }
    }

    // Solve the circuit state for the current frame
    solve(components, wires, steps = 10) {
        if (components.length === 0) {
            this.nodes = [];
            this.pinToNodeMap.clear();
            return;
        }

        // 1. Build Node Network (Grouping connected pins together)
        this.buildNodes(components, wires);

        // 2. Run relaxation solver iterations to find voltages
        for (let step = 0; step < steps; step++) {
            this.iterateRelaxation(components);
        }

        // 3. Post-solve: Calculate currents and update component states
        this.updateComponentStates(components);

        // 4. Update Wireless and Magnetic coupling
        this.solveWirelessAndMagnetics(components);

        this.time += this.dt;
    }

    buildNodes(components, wires) {
        this.pinToNodeMap.clear();
        const allPins = [];

        // Collect all pins in the circuit
        components.forEach(comp => {
            comp.pins.forEach(pin => {
                const pinKey = `${comp.id}_${pin.id}`;
                allPins.push({ key: pinKey, comp, pin });
            });
        });

        // Disjoint-set / Union-find to group connected pins
        const parent = new Map();
        allPins.forEach(p => parent.set(p.key, p.key));

        function find(i) {
            let p = parent.get(i);
            while (p !== parent.get(p)) {
                p = parent.get(p);
            }
            return p;
        }

        function union(i, j) {
            const rootI = find(i);
            const rootJ = find(j);
            if (rootI !== rootJ) {
                parent.set(rootI, rootJ);
            }
        }

        // Union pins connected by wires
        wires.forEach(wire => {
            if (wire.from && wire.to) {
                const fromKey = `${wire.from.comp.id}_${wire.from.pin.id}`;
                const toKey = `${wire.to.comp.id}_${wire.to.pin.id}`;
                union(fromKey, toKey);
            }
        });

        // Group pins by their root parent
        const groups = new Map();
        allPins.forEach(p => {
            const root = find(p.key);
            if (!groups.has(root)) {
                groups.set(root, []);
            }
            groups.get(root).push(p);
        });

        // Create simulation node structures, preserving previous voltages where possible
        const oldPinToNodeMap = new Map(this.pinToNodeMap);
        this.nodes = [];

        let nodeId = 0;
        groups.forEach((pins) => {
            let initialVoltage = 0;
            
            // Try to find if any pin in this group already had a voltage in the last frame
            for (const p of pins) {
                const oldNode = oldPinToNodeMap.get(p.key);
                if (oldNode) {
                    initialVoltage = oldNode.voltage;
                    break;
                }
            }

            const node = {
                id: nodeId++,
                pins: pins.map(p => ({ comp: p.comp, pinId: p.pin.id })),
                voltage: initialVoltage,
                nextVoltage: initialVoltage,
                isFixed: false,
                fixedVoltage: 0,
                weight: 0.001 // Default low self-impedance/leakage to prevent floats
            };

            this.nodes.push(node);
            pins.forEach(p => {
                this.pinToNodeMap.set(p.key, node);
            });
        });
    }

    // Get the node associated with a specific component pin
    getNode(compId, pinId) {
        return this.pinToNodeMap.get(`${compId}_${pinId}`);
    }

    getVoltage(compId, pinId) {
        const node = this.getNode(compId, pinId);
        return node ? node.voltage : 0;
    }

    // Iteratively resolve node voltages using relaxation (weighted average of connected nodes)
    iterateRelaxation(components) {
        // Reset node accumulators
        this.nodes.forEach(node => {
            node.sumV = 0;
            node.sumW = 0;
            node.isFixed = false;
        });

        // Apply constant Ground reference (0V)
        components.forEach(comp => {
            if (comp.type === 'Ground') {
                const node = this.getNode(comp.id, '1');
                if (node) {
                    node.isFixed = true;
                    node.fixedVoltage = 0;
                }
            }
        });

        // Apply Battery sources
        components.forEach(comp => {
            if (comp.type === 'Battery') {
                const nodePos = this.getNode(comp.id, '1'); // '+'
                const nodeNeg = this.getNode(comp.id, '2'); // '-'
                const voltageVal = comp.value; // e.g. 9V

                if (nodePos && nodeNeg) {
                    // Let negative terminal influence positive, and vice versa
                    // Pos = Neg + 9V, Neg = Pos - 9V
                    const w = 1000; // Battery internal conductance (high)
                    
                    nodePos.sumV += (nodeNeg.voltage + voltageVal) * w;
                    nodePos.sumW += w;
                    
                    nodeNeg.sumV += (nodePos.voltage - voltageVal) * w;
                    nodeNeg.sumW += w;
                }
            }
        });

        // Apply component conductances
        components.forEach(comp => {
            if (comp.type === 'Resistor' || comp.type === 'Potentiometer') {
                if (comp.type === 'Resistor') {
                    const nodeA = this.getNode(comp.id, '1');
                    const nodeB = this.getNode(comp.id, '2');
                    if (nodeA && nodeB) {
                        const resistance = Math.max(1, comp.value);
                        const g = 1 / resistance;
                        nodeA.sumV += nodeB.voltage * g;
                        nodeA.sumW += g;
                        nodeB.sumV += nodeA.voltage * g;
                        nodeB.sumW += g;
                    }
                } else { // Potentiometer (3 pins)
                    const nodeCW = this.getNode(comp.id, '1');
                    const nodeWIP = this.getNode(comp.id, '2');
                    const nodeCCW = this.getNode(comp.id, '3');
                    const totalR = Math.max(10, comp.value);
                    const wiper = Math.max(0.001, Math.min(0.999, comp.properties.wiper));

                    const r1 = totalR * wiper;
                    const r2 = totalR * (1 - wiper);
                    const g1 = 1 / r1;
                    const g2 = 1 / r2;

                    if (nodeCW && nodeWIP) {
                        nodeCW.sumV += nodeWIP.voltage * g1;
                        nodeCW.sumW += g1;
                        nodeWIP.sumV += nodeCW.voltage * g1;
                        nodeWIP.sumW += g1;
                    }
                    if (nodeCCW && nodeWIP) {
                        nodeCCW.sumV += nodeWIP.voltage * g2;
                        nodeCCW.sumW += g2;
                        nodeWIP.sumV += nodeCCW.voltage * g2;
                        nodeWIP.sumW += g2;
                    }
                }
            }

            else if (comp.type === 'Switch') {
                const nodeA = this.getNode(comp.id, '1');
                const nodeB = this.getNode(comp.id, '2');
                if (nodeA && nodeB) {
                    const g = comp.properties.isOpen ? 1e-9 : 1e3; // Open = Gigaohm, Closed = Milliohm
                    nodeA.sumV += nodeB.voltage * g;
                    nodeA.sumW += g;
                    nodeB.sumV += nodeA.voltage * g;
                    nodeB.sumW += g;
                }
            }

            else if (comp.type === 'LED') {
                const nodeA = this.getNode(comp.id, '1'); // Anode
                const nodeK = this.getNode(comp.id, '2'); // Cathode
                if (nodeA && nodeK) {
                    const vDiff = nodeA.voltage - nodeK.voltage;
                    const forwardV = comp.value; // threshold (2V)
                    let g = 1e-7; // High resistance when off

                    if (vDiff > forwardV) {
                        // Conducting forward biased
                        g = 0.5; // low resistance (2 ohms)
                    }

                    nodeA.sumV += nodeK.voltage * g;
                    nodeA.sumW += g;
                    nodeK.sumV += nodeA.voltage * g;
                    nodeK.sumW += g;
                }
            }

            else if (comp.type === 'Capacitor') {
                const nodeA = this.getNode(comp.id, '1');
                const nodeB = this.getNode(comp.id, '2');
                if (nodeA && nodeB) {
                    // Companion model: Capacitor acts like a voltage source in series with equivalent resistance
                    // Req = dt / C
                    const C = comp.value * 1e-6; // convert microFarads
                    const Req = Math.max(0.1, this.dt / C);
                    const g = 1 / Req;
                    const vCap = comp.state.voltage;

                    // I = C * dv/dt = (V_A - V_B - V_cap) / Req
                    // Node A receives (Node B + V_cap)
                    nodeA.sumV += (nodeB.voltage + vCap) * g;
                    nodeA.sumW += g;

                    // Node B receives (Node A - V_cap)
                    nodeB.sumV += (nodeA.voltage - vCap) * g;
                    nodeB.sumW += g;
                }
            }

            else if (comp.type === 'Inductor') {
                const nodeA = this.getNode(comp.id, '1');
                const nodeB = this.getNode(comp.id, '2');
                if (nodeA && nodeB) {
                    // Inductor acts like a current source in parallel with resistance
                    // In steady state, inductor is a short circuit.
                    // We model inductor resistance. Let's say L = comp.value * 1e-3.
                    // Req = L / dt.
                    const L = comp.value * 1e-3;
                    const Req = Math.max(0.1, L / this.dt);
                    const g = 1 / Req;
                    
                    // Inductor history current: IL
                    const il = comp.state.current || 0;
                    // I_tot = (V_A - V_B)/Req + IL
                    // Node A:
                    nodeA.sumV += (nodeB.voltage - il * Req) * g;
                    nodeA.sumW += g;
                    // Node B:
                    nodeB.sumV += (nodeA.voltage + il * Req) * g;
                    nodeB.sumW += g;
                }
            }

            else if (comp.type === 'Transformer') {
                const nodeP1 = this.getNode(comp.id, '1');
                const nodeP2 = this.getNode(comp.id, '2');
                const nodeS1 = this.getNode(comp.id, '3');
                const nodeS2 = this.getNode(comp.id, '4');

                // Primary acts as resistor. Secondary acts as voltage source coupled to primary AC change.
                const rPri = 10; // primary coil resistance
                const gPri = 1 / rPri;
                if (nodeP1 && nodeP2) {
                    nodeP1.sumV += nodeP2.voltage * gPri;
                    nodeP1.sumW += gPri;
                    nodeP2.sumV += nodeP1.voltage * gPri;
                    nodeP2.sumW += gPri;
                }

                if (nodeS1 && nodeS2) {
                    // Enforce V_sec = V_prim_delta * ratio
                    const ratio = comp.value; // turns ratio
                    const vSecTarget = comp.state.secondaryVoltage || 0;
                    
                    const w = 100; // secondary output driver strength
                    nodeS1.sumV += (nodeS2.voltage + vSecTarget) * w;
                    nodeS1.sumW += w;
                    nodeS2.sumV += (nodeS1.voltage - vSecTarget) * w;
                    nodeS2.sumW += w;
                }
            }

            else if (comp.type === 'ReedSwitch') {
                const nodeA = this.getNode(comp.id, '1');
                const nodeB = this.getNode(comp.id, '2');
                if (nodeA && nodeB) {
                    const isOpen = comp.properties.isOpen;
                    const g = isOpen ? 1e-9 : 1e3;
                    nodeA.sumV += nodeB.voltage * g;
                    nodeA.sumW += g;
                    nodeB.sumV += nodeA.voltage * g;
                    nodeB.sumW += g;
                }
            }

            else if (comp.type === 'Transistor') {
                const nodeC = this.getNode(comp.id, '1'); // Collector
                const nodeB = this.getNode(comp.id, '2'); // Base
                const nodeE = this.getNode(comp.id, '3'); // Emitter
                
                if (nodeC && nodeB && nodeE) {
                    const vbe = nodeB.voltage - nodeE.voltage;
                    const beta = comp.value;
                    
                    // Base-Emitter Diode effect
                    let gBE = 1e-7;
                    if (vbe > 0.6) {
                        gBE = 0.1; // starts conducting
                    }
                    nodeB.sumV += nodeE.voltage * gBE;
                    nodeB.sumW += gBE;
                    nodeE.sumV += nodeB.voltage * gBE;
                    nodeE.sumW += gBE;

                    // Collector-Emitter current source driven by Base current
                    const ib = Math.max(0, (vbe - 0.6) * gBE);
                    const icTarget = ib * beta;
                    
                    // Model as resistance between C and E that drops when ib rises
                    let gCE = 1e-7; // off
                    if (vbe > 0.6) {
                        gCE = Math.min(10, icTarget / Math.max(0.1, nodeC.voltage - nodeE.voltage));
                    }
                    
                    nodeC.sumV += nodeE.voltage * gCE;
                    nodeC.sumW += gCE;
                    nodeE.sumV += nodeC.voltage * gCE;
                    nodeE.sumW += gCE;
                }
            }

            // Wireless Components power connections
            else if (comp.type === 'Transmitter' || comp.type === 'Jammer') {
                const nodeVCC = this.getNode(comp.id, '1');
                const nodeGND = this.getNode(comp.id, '2');
                if (nodeVCC && nodeGND) {
                    const internalLoadR = 500; // draws a bit of power (VCC to GND)
                    const g = 1 / internalLoadR;
                    nodeVCC.sumV += nodeGND.voltage * g;
                    nodeVCC.sumW += g;
                    nodeGND.sumV += nodeVCC.voltage * g;
                    nodeGND.sumW += g;
                }

                if (comp.type === 'Transmitter') {
                    // High impedance input pin 3 (IN)
                    const nodeIN = this.getNode(comp.id, '3');
                    if (nodeIN) {
                        const g = 1e-7;
                        nodeIN.sumW += g;
                    }
                }
            }

            else if (comp.type === 'Receiver') {
                const nodeVCC = this.getNode(comp.id, '1');
                const nodeGND = this.getNode(comp.id, '2');
                const nodeOUT = this.getNode(comp.id, '3');
                
                if (nodeVCC && nodeGND) {
                    const internalLoadR = 500;
                    const g = 1 / internalLoadR;
                    nodeVCC.sumV += nodeGND.voltage * g;
                    nodeVCC.sumW += g;
                    nodeGND.sumV += nodeVCC.voltage * g;
                    nodeGND.sumW += g;
                }

                if (nodeOUT && nodeGND) {
                    // Out pin drives signal output (0V to 5V) based on wireless state
                    const vCCVal = nodeVCC ? nodeVCC.voltage - nodeGND.voltage : 0;
                    const receiverActive = vCCVal > 2.0; // needs power
                    
                    const outVoltage = receiverActive ? (comp.state.receivedValue * 5.0) : 0;
                    const w = 100; // drive output
                    
                    nodeOUT.sumV += (nodeGND.voltage + outVoltage) * w;
                    nodeOUT.sumW += w;
                }
            }

            // Logic Gates: Inputs high impedance, Output driven
            else if (comp.type === 'AND' || comp.type === 'OR') {
                const nodeA = this.getNode(comp.id, '1');
                const nodeB = this.getNode(comp.id, '2');
                const nodeO = this.getNode(comp.id, '3');
                
                if (nodeA) nodeA.sumW += 1e-7;
                if (nodeB) nodeB.sumW += 1e-7;

                if (nodeO) {
                    const valA = nodeA ? nodeA.voltage > 2.5 : false;
                    const valB = nodeB ? nodeB.voltage > 2.5 : false;
                    const outHigh = comp.type === 'AND' ? (valA && valB) : (valA || valB);
                    const outV = outHigh ? 5.0 : 0.0;
                    
                    const w = 100; // output driver
                    nodeO.sumV += outV * w;
                    nodeO.sumW += w;
                }
            }

            else if (comp.type === 'NOT') {
                const nodeI = this.getNode(comp.id, '1');
                const nodeO = this.getNode(comp.id, '2');
                
                if (nodeI) nodeI.sumW += 1e-7;

                if (nodeO) {
                    const valI = nodeI ? nodeI.voltage > 2.5 : false;
                    const outHigh = !valI;
                    const outV = outHigh ? 5.0 : 0.0;
                    
                    const w = 100; // output driver
                    nodeO.sumV += outV * w;
                    nodeO.sumW += w;
                }
            }
            else if (comp.type === 'Timer555') {
                const nodeGND    = this.getNode(comp.id, '1');
                const nodeTRIG   = this.getNode(comp.id, '2');
                const nodeOUT    = this.getNode(comp.id, '3');
                const nodeRESET  = this.getNode(comp.id, '4');
                const nodeCTRL   = this.getNode(comp.id, '5');
                const nodeTHRESH = this.getNode(comp.id, '6');
                const nodeDISCH  = this.getNode(comp.id, '7');
                const nodeVCC    = this.getNode(comp.id, '8');

                if (nodeVCC && nodeGND) {
                    // Internal draw: VCC to GND via ~6kΩ internal resistor chain
                    const gInt = 1 / 6000;
                    nodeVCC.sumV += nodeGND.voltage * gInt; nodeVCC.sumW += gInt;
                    nodeGND.sumV += nodeVCC.voltage * gInt; nodeGND.sumW += gInt;

                    const vcc = nodeVCC.voltage - nodeGND.voltage;
                    const vgnd = nodeGND ? nodeGND.voltage : 0;

                    // Control voltage (pin 5) — default 2/3 VCC if floating
                    const vCtrl = nodeCTRL ? nodeCTRL.voltage : (vgnd + vcc * 2 / 3);
                    const threshRef = vCtrl;
                    const trigRef   = vCtrl / 2;

                    // RS latch logic
                    const vThresh = nodeTHRESH ? nodeTHRESH.voltage : 0;
                    const vTrig   = nodeTRIG   ? nodeTRIG.voltage   : vcc;
                    const vReset  = nodeRESET  ? nodeRESET.voltage  : vcc; // active LOW

                    if (vReset < 0.4) {
                        comp.state.latch = false; // force reset
                    } else {
                        if (vThresh > threshRef) comp.state.latch = false; // comparator 1 -> Reset
                        if (vTrig   < trigRef)   comp.state.latch = true;  // comparator 2 -> Set
                    }

                    const outV = comp.state.latch ? (vgnd + vcc * 0.9) : vgnd;
                    comp.state.output = outV;
                    comp.state.dischargeLow = !comp.state.latch;

                    // Drive output pin (strong driver)
                    if (nodeOUT) {
                        const wOut = 200;
                        nodeOUT.sumV += outV * wOut;
                        nodeOUT.sumW += wOut;
                    }

                    // Discharge pin: pull to GND when latch=false, else high-Z
                    if (nodeDISCH && nodeGND) {
                        const gDisch = comp.state.dischargeLow ? 500 : 1e-8;
                        nodeDISCH.sumV += nodeGND.voltage * gDisch;
                        nodeDISCH.sumW += gDisch;
                    }

                    // Threshold and trigger are high-impedance inputs
                    if (nodeTHRESH) nodeTHRESH.sumW += 1e-7;
                    if (nodeTRIG)   nodeTRIG.sumW   += 1e-7;
                }
            }

            else if (comp.type === 'Counter4017') {
                const nodeVCC = this.getNode(comp.id, 'vcc');
                const nodeGND = this.getNode(comp.id, 'gnd');
                const nodeCLK = this.getNode(comp.id, 'clk');
                const nodeINH = this.getNode(comp.id, 'inh');
                const nodeRST = this.getNode(comp.id, 'rst');

                if (nodeVCC && nodeGND) {
                    const gInt = 1 / 20000;
                    nodeVCC.sumV += nodeGND.voltage * gInt; nodeVCC.sumW += gInt;
                    nodeGND.sumV += nodeVCC.voltage * gInt; nodeGND.sumW += gInt;

                    const vcc = nodeVCC.voltage;
                    const vgnd = nodeGND.voltage;
                    const supplyV = vcc - vgnd;

                    if (supplyV > 2.0) {
                        // Rising-edge clock detection
                        const vClk = nodeCLK ? nodeCLK.voltage : 0;
                        const vInh = nodeINH ? nodeINH.voltage : 0;
                        const vRst = nodeRST ? nodeRST.voltage : 0;

                        if (vRst > 2.5) {
                            comp.state.count = 0;
                        } else if (vClk > 2.5 && comp.state.lastClk <= 2.5 && vInh <= 2.5) {
                            comp.state.count = (comp.state.count + 1) % 10;
                        }
                        comp.state.lastClk = vClk;

                        // Drive Q outputs: only the active one is high
                        const qPins = ['q0','q1','q2','q3','q4','q5','q6','q7'];
                        const wQ = 200;
                        qPins.forEach((pid, i) => {
                            const n = this.getNode(comp.id, pid);
                            if (n) {
                                const outV = (comp.state.count === i) ? (vgnd + supplyV * 0.9) : vgnd;
                                n.sumV += outV * wQ;
                                n.sumW += wQ;
                            }
                        });

                        // Q8, Q9 via state
                        ['q8','q9','car'].forEach((pid, i) => {
                            const n = this.getNode(comp.id, pid);
                            if (n) {
                                const idx = i + 8;
                                const outV = (comp.state.count === idx) ? (vgnd + supplyV * 0.9) : vgnd;
                                n.sumV += outV * wQ;
                                n.sumW += wQ;
                            }
                        });
                    }

                    if (nodeCLK) nodeCLK.sumW += 1e-7;
                    if (nodeINH) nodeINH.sumW += 1e-7;
                    if (nodeRST) nodeRST.sumW += 1e-7;
                }
            }

        });

        // 4. Convergence step (update node voltages)
        this.nodes.forEach(node => {
            if (node.isFixed) {
                node.voltage = node.fixedVoltage;
            } else if (node.sumW > 0) {
                // Relaxation step: new voltage is weighted sum of neighbors / sum of weights
                const leakConductance = 1e-6; // Small bleed to 0V for stability (avoids infinite float)
                node.voltage = (node.sumV) / (node.sumW + leakConductance);
            } else {
                node.voltage = 0;
            }
        });
    }

    // Compute currents through components and update capacitor/inductor energy state
    updateComponentStates(components) {
        components.forEach(comp => {
            if (comp.type === 'Resistor') {
                const v1 = this.getVoltage(comp.id, '1');
                const v2 = this.getVoltage(comp.id, '2');
                comp.state.voltage = v1 - v2;
                comp.state.current = (v1 - v2) / Math.max(1, comp.value);
            } 
            
            else if (comp.type === 'Battery') {
                // Sum current from attached pins
                const nodePos = this.getNode(comp.id, '1');
                // Current is computed roughly based on load resistor currents
                comp.state.current = 0; // Filled from downstream
            }

            else if (comp.type === 'LED') {
                const v1 = this.getVoltage(comp.id, '1');
                const v2 = this.getVoltage(comp.id, '2');
                const vDiff = v1 - v2;
                comp.state.voltage = vDiff;
                
                if (vDiff > comp.value) {
                    comp.state.current = (vDiff - comp.value) / 2.0; // ~2 ohms active resistance
                    comp.state.brightness = Math.min(1.0, comp.state.current * 0.5); // saturation glow
                } else {
                    comp.state.current = 0;
                    comp.state.brightness = 0;
                }
            }

            else if (comp.type === 'Capacitor') {
                const v1 = this.getVoltage(comp.id, '1');
                const v2 = this.getVoltage(comp.id, '2');
                const vDiff = v1 - v2;
                
                // Update internal charge voltage towards Vdiff
                // I = C * dVc/dt
                const C = comp.value * 1e-6; // microFarads
                const Req = Math.max(0.1, this.dt / C);
                const iC = (vDiff - comp.state.voltage) / Req;
                
                comp.state.voltage += (iC * this.dt) / C;
                comp.state.current = iC;
            }

            else if (comp.type === 'Inductor') {
                const v1 = this.getVoltage(comp.id, '1');
                const v2 = this.getVoltage(comp.id, '2');
                const vDiff = v1 - v2;
                
                // dIL/dt = VL / L
                const L = comp.value * 1e-3; // milliHenries
                const currentChange = (vDiff / L) * this.dt;
                
                comp.state.current = (comp.state.current || 0) + currentChange;
                // Add decay/resistance losses so current doesn't grow to infinity
                comp.state.current *= 0.98;
                comp.state.voltage = vDiff;
                
                // Magnetic field B proportional to current
                comp.state.magneticField = Math.abs(comp.state.current);
            }

            else if (comp.type === 'Transformer') {
                const v1 = this.getVoltage(comp.id, '1');
                const v2 = this.getVoltage(comp.id, '2');
                const vPri = v1 - v2;
                
                // Transformers only respond to AC changes!
                const prevVPri = comp.state.primaryVoltage || 0;
                const dV = vPri - prevVPri;
                
                comp.state.primaryVoltage = vPri;
                // Induced voltage on secondary proportional to derivative of primary voltage
                // and turns ratio
                comp.state.secondaryVoltage = dV * comp.value * 10; // gain scaling for visualization
                // Slowly bleed secondary voltage back to 0
                comp.state.secondaryVoltage *= 0.95;
            }

            else if (comp.type === 'Transistor') {
                const vc = this.getVoltage(comp.id, '1');
                const vb = this.getVoltage(comp.id, '2');
                const ve = this.getVoltage(comp.id, '3');
                
                const vbe = vb - ve;
                const beta = comp.value;
                
                if (vbe > 0.6) {
                    comp.state.vbe = vbe;
                    comp.state.ib = (vbe - 0.6) * 0.1;
                    comp.state.ic = comp.state.ib * beta;
                    comp.state.vce = vc - ve;
                    comp.state.current = comp.state.ic;
                } else {
                    comp.state.vbe = vbe;
                    comp.state.ib = 0;
                    comp.state.ic = 0;
                    comp.state.vce = vc - ve;
                    comp.state.current = 0;
                }
            }

            // --- Thermal tracking for every component ---
            {
                const v = Math.abs(comp.state.voltage || 0);
                const i = Math.abs(comp.state.current || 0);
                const power = v * i; // Watts dissipated

                const prevTemp = comp.state.temperature !== undefined ? comp.state.temperature : 20;
                const ambientTemp = 20;
                const heatRate = 20.0;    // °C per watt per step
                const coolRate = 0.004;   // exponential bleed toward ambient

                comp.state.temperature = prevTemp
                    + power * heatRate
                    - (prevTemp - ambientTemp) * coolRate;
                comp.state.temperature = Math.max(ambientTemp, comp.state.temperature);

                // Component-specific failure thresholds
                const maxTemp = {
                    Resistor: 130, Capacitor: 85, LED: 80, Transistor: 150,
                    Inductor: 120, Battery: 60, Transmitter: 100, Receiver: 100
                }[comp.type] || 160;

                if (!comp.state.blown && comp.state.temperature > maxTemp) {
                    comp.state.blown = true;
                    // Burst of initial smoke particles
                    for (let k = 0; k < 10; k++) {
                        this.smokeParticles.push({
                            compId: comp.id,
                            offsetX: (Math.random() - 0.5) * 24,
                            offsetY: (Math.random() - 0.5) * 24,
                            vx: (Math.random() - 0.5) * 1.5,
                            vy: -1.0 - Math.random() * 2.0,
                            age: 0,
                            maxAge: 70 + Math.random() * 40,
                            size: 4 + Math.random() * 6
                        });
                    }
                }
            }
        });
    }

    // Handles wireless signals, electromagnetic interactions, and jammers
    solveWirelessAndMagnetics(components) {
        // --- 1. Magnetics / Reed Switch triggers ---
        const magneticSources = components.filter(c => 
            (c.type === 'Inductor' && c.state.magneticField > 0.05)
        );

        const reedSwitches = components.filter(c => c.type === 'ReedSwitch');
        
        reedSwitches.forEach(reed => {
            let maxFieldDetected = 0;
            magneticSources.forEach(source => {
                const dist = Math.hypot(source.x - reed.x, source.y - reed.y);
                if (dist < 150) { // range of magnetic induction (150px)
                    const fieldContribution = source.state.magneticField * (1 - dist / 150);
                    if (fieldContribution > maxFieldDetected) {
                        maxFieldDetected = fieldContribution;
                    }
                }
            });
            reed.state.magneticFluxDetected = maxFieldDetected;
            // Trigger threshold: field strength > 0.2
            reed.properties.isOpen = (maxFieldDetected < 0.2);
        });

        // --- 2. Wireless RF Signals & Jamming ---
        const transmitters = components.filter(c => c.type === 'Transmitter');
        const receivers = components.filter(c => c.type === 'Receiver');
        const jammers = components.filter(c => c.type === 'Jammer');

        // Check if RF components are active (powered VCC > GND)
        transmitters.forEach(tx => {
            const vccNode = this.getNode(tx.id, '1');
            const gndNode = this.getNode(tx.id, '2');
            const inNode  = this.getNode(tx.id, '3');
            
            const powered = vccNode && gndNode && (vccNode.voltage - gndNode.voltage > 2.0);
            tx.state.active = powered;
            tx.state.signalValue = powered && inNode ? (inNode.voltage > 2.5 ? 1 : 0) : 0;

            // UART character-stream encoder
            if (powered) {
                const uart = tx.state.uart;
                uart.charTimer = (uart.charTimer || 0) + 1;
                const stepsPerChar = 50;
                if (uart.charTimer >= stepsPerChar) {
                    uart.charTimer = 0;
                    const msg = tx.properties.message || 'HELLO\n';
                    uart.charIndex = ((uart.charIndex || 0) + 1) % msg.length;
                    uart.currentChar = msg[uart.charIndex];
                }
            }
        });

        jammers.forEach(jam => {
            const vccNode = this.getNode(jam.id, '1');
            const gndNode = this.getNode(jam.id, '2');
            jam.state.active = vccNode && gndNode && (vccNode.voltage - gndNode.voltage > 2.0);
        });

        // Process Spectrogram data structure for rendering
        // Clear spectrogram and populate based on active RF sources
        this.spectrogramData.fill(0);
        // Add random thermal noise floor
        for (let i = 0; i < this.spectrogramData.length; i++) {
            this.spectrogramData[i] = Math.random() * 0.05;
        }

        // Add Transmitter peaks to the spectrogram
        transmitters.forEach(tx => {
            if (tx.state.active) {
                const freq = tx.properties.frequency; // e.g. 433 MHz
                const power = tx.properties.power;     // e.g. 100 mW
                
                // Map frequency 300 - 900 MHz to 0 - 127 index
                const idx = Math.round(((freq - 300) / 600) * 127);
                if (idx >= 0 && idx < 128) {
                    const amplitude = (power / 500) * 0.8; // max amplitude
                    this.spectrogramData[idx] += amplitude;
                    // Spread peak slightly
                    if (idx > 0) this.spectrogramData[idx-1] += amplitude * 0.4;
                    if (idx < 127) this.spectrogramData[idx+1] += amplitude * 0.4;
                }
            }
        });

        // Add Jammer noise bands to spectrogram
        jammers.forEach(jam => {
            if (jam.state.active) {
                const freq = jam.properties.frequency;
                const power = jam.properties.power;
                const centerIdx = Math.round(((freq - 300) / 600) * 127);
                
                // Jammer is broadband, spreads over a range (e.g. +/- 10 index steps)
                const jamRadius = 12;
                const maxNoise = (power / 500) * 0.6;
                
                for (let offset = -jamRadius; offset <= jamRadius; offset++) {
                    const idx = centerIdx + offset;
                    if (idx >= 0 && idx < 128) {
                        // Gaussian noise distribution or simple random bar
                        const distScale = 1 - Math.abs(offset) / jamRadius;
                        this.spectrogramData[idx] += (maxNoise * distScale) + (Math.random() * 0.15 * distScale);
                    }
                }
            }
        });

        // Update Receivers
        receivers.forEach(rx => {
            const vccNode = this.getNode(rx.id, '1');
            const gndNode = this.getNode(rx.id, '2');
            const powered = vccNode && gndNode && (vccNode.voltage - gndNode.voltage > 2.0);
            
            if (!powered) {
                rx.state.signalStrength = 0;
                rx.state.receivedValue = 0;
                rx.state.isJammed = false;
                return;
            }

            const rxFreq = rx.properties.frequency;
            let maxSignalDetected = 0;
            let bestTxSignal = 0;
            let totalJammerInterference = 0;

            // Compute signal power from transmitters
            transmitters.forEach(tx => {
                if (tx.state.active && tx.properties.frequency === rxFreq) {
                    const dist = Math.hypot(tx.x - rx.x, tx.y - rx.y);
                    const txPower = tx.properties.power; // in mW
                    // Signal drops by inverse square of distance
                    const pathLossFactor = 1 / (1 + (dist / 100) ** 2);
                    const receivedSignalPower = txPower * pathLossFactor;
                    
                    if (receivedSignalPower > maxSignalDetected) {
                        maxSignalDetected = receivedSignalPower;
                        bestTxSignal = tx.state.signalValue;
                    }
                }
            });

            // Compute noise power from jammers
            jammers.forEach(jam => {
                if (jam.state.active) {
                    // Check if receiver frequency falls inside jammer's frequency influence
                    const jamFreq = jam.properties.frequency;
                    const freqDiff = Math.abs(rxFreq - jamFreq);
                    
                    if (freqDiff < 60) { // Jammer bandwidth is +/- 60 MHz
                        const dist = Math.hypot(jam.x - rx.x, jam.y - rx.y);
                        const jamPower = jam.properties.power;
                        const pathLossFactor = 1 / (1 + (dist / 100) ** 2);
                        
                        // Noise contribution decays as frequency moves away from center
                        const frequencyFilter = 1 - freqDiff / 60;
                        totalJammerInterference += jamPower * pathLossFactor * frequencyFilter;
                    }
                }
            });

            // Signal to Noise Ratio calculation
            const noiseFloor = 1.0; // thermal background noise constant
            const totalNoise = noiseFloor + totalJammerInterference;
            const snr = maxSignalDetected / totalNoise;

            rx.state.isJammed = totalJammerInterference > 2.0 && snr < 1.5;
            
            if (maxSignalDetected > 0.5 && snr >= 1.5) {
                // Signal locked
                rx.state.signalStrength = Math.min(1.0, snr / 10.0);
                rx.state.receivedValue = bestTxSignal;

                // UART decode: receive character from best TX
                let bestTx = transmitters.find(tx =>
                    tx.state.active && tx.properties.frequency === rxFreq
                );
                if (bestTx) {
                    const uart = rx.state.uart;
                    uart.charTimer = (uart.charTimer || 0) + 1;
                    if (uart.charTimer >= 50) {
                        uart.charTimer = 0;
                        const ch = bestTx.state.uart.currentChar || '';
                        if (ch) rx.state.uart.log = (rx.state.uart.log || '').slice(-280) + ch;
                    }
                }
            } else {
                // No signal or jammed
                rx.state.signalStrength = maxSignalDetected > 0.5 ? 0.1 : 0;
                rx.state.receivedValue = 0;

                // Corrupt UART log with noise characters when jammed
                if (rx.state.isJammed) {
                    const uart = rx.state.uart;
                    uart.charTimer = (uart.charTimer || 0) + 1;
                    if (uart.charTimer >= 8) {
                        uart.charTimer = 0;
                        const garbage = '#@%?!*&^~\x00\x01';
                        rx.state.uart.log = (rx.state.uart.log || '').slice(-280)
                            + garbage[Math.floor(Math.random() * garbage.length)];
                    }
                }
            }
        });
    }
}
