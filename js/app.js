// ElectroType main application manager
import { Editor } from './editor.js';
import { PcbEditor } from './pcb.js';
import { Renderer } from './render.js';

class App {
    constructor() {
        this.components = [];
        this.wires = [];
        this.pcbTraces = [];
        
        // Mode state
        this.mode = 'schematic'; // 'schematic' or 'pcb'
        this.isSimRunning = true;
        this.simSpeed = 50; // slider scale
        
        // Selected type for placement from library
        this.placementType = null;
        this.selectedComponent = null;

        // Connectivity lists
        this.nets = []; // computed electrical nets
        this.pcbConnections = new Map(); // netId -> { pads, routedGroups, unroutedPairs }

        // Core subsystems
        this.canvas = document.getElementById('editor-canvas');
        this.editor = new Editor(this.canvas, this);
        this.pcbEditor = new PcbEditor(this.canvas, this);
        
        // Import Simulator & Renderer dynamically to make module loading clean
        this.init();
    }

    async init() {
        const { Simulator } = await import('./simulator.js');
        const { Renderer } = await import('./render.js');

        this.simulator = new Simulator();
        this.renderer = new Renderer(this.canvas, this);

        this.resizeCanvas();
        window.addEventListener('resize', () => this.resizeCanvas());

        this.bindUiEvents();
        this.startSimulationLoop();
        this.loadSampleCircuit();
    }

    resizeCanvas() {
        const workspace = this.canvas.parentElement;
        const w = workspace.clientWidth;
        const h = workspace.clientHeight;
        
        this.editor.resize(w, h);
        this.pcbEditor.resize(w, h);
    }

    startSimulationLoop() {
        const loop = () => {
            if (this.isSimRunning) {
                // Determine simulator steps based on speed slider
                const steps = Math.ceil(this.simSpeed / 5);
                this.simulator.solve(this.components, this.wires, steps);
            }

            // Draw based on mode
            const activeEditor = this.mode === 'schematic' ? this.editor : this.pcbEditor;
            this.renderer.draw(this.mode, activeEditor);

            requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
    }

    // --- CIRCUIT MUTATION METHODS ---

    addComponent(comp) {
        this.components.push(comp);
        this.recalculateNets();
    }

    deleteComponent(comp) {
        // Remove component
        this.components = this.components.filter(c => c !== comp);
        
        // Remove all attached wires
        this.wires = this.wires.filter(w => w.from.comp !== comp && w.to.comp !== comp);

        // Remove related PCB copper traces
        this.recalculateNets();

        if (this.selectedComponent === comp) {
            this.selectComponent(null);
        }
    }

    addWire(start, end) {
        // Prevent duplicate wires
        const exists = this.wires.some(w => 
            (w.from.comp === start.comp && w.from.pin === start.pin && w.to.comp === end.comp && w.to.pin === end.pin) ||
            (w.from.comp === end.comp && w.from.pin === end.pin && w.to.comp === start.comp && w.to.pin === start.pin)
        );

        if (!exists) {
            this.wires.push({
                from: { comp: start.comp, pin: start.pin, index: start.index },
                to: { comp: end.comp, pin: end.pin, index: end.index }
            });
            this.recalculateNets();
        }
    }

    deleteWire(index) {
        this.wires.splice(index, 1);
        this.recalculateNets();
    }

    // --- NETLIST GENERATION ---

    recalculateNets() {
        const allPins = [];
        this.components.forEach(comp => {
            comp.pins.forEach(pin => {
                allPins.push({ key: `${comp.id}_${pin.id}`, compId: comp.id, pinId: pin.id });
            });
        });

        // Disjoint-set union pins connected by wires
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

        this.wires.forEach(wire => {
            const fromKey = `${wire.from.comp.id}_${wire.from.pin.id}`;
            const toKey = `${wire.to.comp.id}_${wire.to.pin.id}`;
            union(fromKey, toKey);
        });

        // Group into net objects
        const netGroups = new Map();
        allPins.forEach(p => {
            const root = find(p.key);
            if (!netGroups.has(root)) {
                netGroups.set(root, []);
            }
            netGroups.get(root).push({ compId: p.compId, pinId: p.pinId });
        });

        this.nets = [];
        let netIdx = 0;
        netGroups.forEach((pins) => {
            // Keep only nets that actually connect more than 1 pin (or have a ground/battery/power source)
            this.nets.push({
                id: `NET_${netIdx++}`,
                pins: pins
            });
        });

        this.recalculatePcbConnections();
    }

    // Get net ID of a specific component pad/pin
    getPadNet(compId, padId) {
        const net = this.nets.find(n => n.pins.some(p => p.compId === compId && p.pinId === padId));
        return net ? net.id : null;
    }

    // --- PCB ROUTING CONNECTIVITY CHECKS ---

    recalculatePcbConnections() {
        this.pcbConnections.clear();

        this.nets.forEach(net => {
            const pads = []; // array of { compId, padId, x, y, root }
            
            // Gather pad world coordinates
            net.pins.forEach(pin => {
                const comp = this.components.find(c => c.id === pin.compId);
                if (comp) {
                    const padCoords = comp.getPadCoords(pin.pinId);
                    pads.push({
                        compId: comp.id,
                        padId: pin.pinId,
                        x: padCoords.x,
                        y: padCoords.y,
                        key: `${comp.id}_${pin.pinId}`
                    });
                }
            });

            if (pads.length < 2) return;

            // Union-find pads of the same net connected by copper traces
            const parent = new Map();
            pads.forEach(p => parent.set(p.key, p.key));

            const findPad = (k) => {
                let p = parent.get(k);
                while (p !== parent.get(p)) {
                    p = parent.get(p);
                }
                return p;
            };

            const unionPads = (k1, k2) => {
                const r1 = findPad(k1);
                const r2 = findPad(k2);
                if (r1 !== r2) {
                    parent.set(r1, r2);
                }
            };

            // Analyze trace connectivity
            // A trace is connected to a pad if it starts/ends near the pad center
            const threshold = 8; // distance buffer
            
            // For each trace belonging to this net
            const netTraces = this.pcbTraces.filter(t => t.netId === net.id);
            
            // Link traces together if they share endpoints, and link to pads
            netTraces.forEach(trace => {
                const startPt = trace.points[0];
                const endPt = trace.points[trace.points.length - 1];

                // Find which pads this trace segment connects
                const connectedPads = [];
                pads.forEach(pad => {
                    const dStart = Math.hypot(pad.x - startPt.x, pad.y - startPt.y);
                    const dEnd = Math.hypot(pad.x - endPt.x, pad.y - endPt.y);
                    
                    if (dStart < threshold || dEnd < threshold) {
                        connectedPads.push(pad);
                    }
                });

                // Union all pads touched by this trace
                for (let i = 0; i < connectedPads.length - 1; i++) {
                    unionPads(connectedPads[i].key, connectedPads[i+1].key);
                }
            });

            // Group pads into fully-routed subgroups
            const groups = new Map();
            pads.forEach(pad => {
                const root = findPad(pad.key);
                if (!groups.has(root)) {
                    groups.set(root, []);
                }
                groups.get(root).push(pad);
            });

            // Draw a rat's nest line between disconnected pad groups
            const unroutedPairs = [];
            const groupList = Array.from(groups.values());

            for (let i = 0; i < groupList.length - 1; i++) {
                // Connect one pad from group i to one pad in group i+1
                const pad1 = groupList[i][0];
                const pad2 = groupList[i+1][0];
                unroutedPairs.push({ from: pad1, to: pad2 });
            }

            this.pcbConnections.set(net.id, {
                pads,
                routedGroups: groupList,
                unroutedPairs
            });
        });
    }

    // --- UI EVENT BINDING ---

    bindUiEvents() {
        // Mode switches
        const btnSchematic = document.getElementById('btn-schematic-mode');
        const btnPcb = document.getElementById('btn-pcb-mode');
        const btnAutoRoute = document.getElementById('btn-auto-route');

        btnSchematic.addEventListener('click', () => {
            this.mode = 'schematic';
            btnSchematic.classList.add('active');
            btnPcb.classList.remove('active');
            btnAutoRoute.classList.add('disabled');
        });

        btnPcb.addEventListener('click', () => {
            this.mode = 'pcb';
            btnPcb.classList.add('active');
            btnSchematic.classList.remove('active');
            btnAutoRoute.classList.remove('disabled');
            this.recalculatePcbConnections();
        });

        btnAutoRoute.addEventListener('click', () => {
            if (this.mode === 'pcb') {
                this.pcbEditor.autoRoute();
            }
        });

        // Simulation controls
        const btnPlay = document.getElementById('btn-play-pause');
        btnPlay.addEventListener('click', () => {
            this.isSimRunning = !this.isSimRunning;
            if (this.isSimRunning) {
                btnPlay.innerHTML = `<span class="icon">&#9658;</span> Run`;
                btnPlay.classList.add('play');
                btnPlay.classList.remove('paused');
            } else {
                btnPlay.innerHTML = `<span class="icon">&#10074;&#10074;</span> Pause`;
                btnPlay.classList.remove('play');
                btnPlay.classList.add('paused');
            }
        });

        const btnReset = document.getElementById('btn-reset');
        btnReset.addEventListener('click', () => {
            this.wires = [];
            this.components = [];
            this.pcbTraces = [];
            this.selectComponent(null);
            this.recalculateNets();
            this.simulator = new (this.simulator.constructor)();
            this.renderer.scopeHistory = [];
        });

        const sliderSpeed = document.getElementById('sim-speed');
        sliderSpeed.addEventListener('input', (e) => {
            this.simSpeed = parseInt(e.target.value);
        });

        // Library Drag/Drop Item selection
        const libraryItems = document.querySelectorAll('.lib-item');
        libraryItems.forEach(item => {
            item.addEventListener('click', () => {
                libraryItems.forEach(el => el.classList.remove('selected'));
                const type = item.getAttribute('data-type');
                if (this.placementType === type) {
                    this.placementType = null;
                } else {
                    this.placementType = type;
                    item.classList.add('selected');
                }
            });
        });

        // Properties Inputs binding
        const propName = document.getElementById('prop-name');
        propName.addEventListener('input', (e) => {
            if (this.selectedComponent) {
                this.selectedComponent.name = e.target.value;
            }
        });

        const propVal = document.getElementById('prop-val');
        propVal.addEventListener('input', (e) => {
            if (this.selectedComponent) {
                this.selectedComponent.value = parseFloat(e.target.value) || 0;
            }
        });

        const propFreq = document.getElementById('prop-freq');
        const displayFreq = document.getElementById('freq-display-val');
        propFreq.addEventListener('input', (e) => {
            const freq = parseInt(e.target.value);
            displayFreq.textContent = freq;
            if (this.selectedComponent) {
                this.selectedComponent.properties.frequency = freq;
                this.selectedComponent.value = freq;
            }
        });

        const propPower = document.getElementById('prop-power');
        const displayPower = document.getElementById('power-display-val');
        propPower.addEventListener('input', (e) => {
            const power = parseInt(e.target.value);
            displayPower.textContent = power;
            if (this.selectedComponent) {
                this.selectedComponent.properties.power = power;
            }
        });

        // Exporters
        document.getElementById('btn-export-bom').addEventListener('click', () => this.exportBOM());
        document.getElementById('btn-export-pcb').addEventListener('click', () => this.exportPCB_SVG());

        // Rotate button in selection details panel
        document.getElementById('btn-rotate-component').addEventListener('click', () => {
            if (this.selectedComponent) {
                this.selectedComponent.rotate();
                this.recalculatePcbConnections();
            }
        });
    }

    selectComponent(comp) {
        this.selectedComponent = comp;
        this.editor.selectedComponent = comp;
        
        const noSelPanel = document.getElementById('no-selection');
        const selPanel = document.getElementById('selection-details');
        
        if (!comp) {
            noSelPanel.classList.remove('hidden');
            selPanel.classList.add('hidden');
            return;
        }

        noSelPanel.classList.add('hidden');
        selPanel.classList.remove('hidden');

        // Populate fields
        document.getElementById('prop-component-type').textContent = comp.type;
        document.getElementById('prop-name').value = comp.name;

        // Show/hide based on component type properties
        const valContainer = document.getElementById('prop-val-container');
        const valLabel = document.getElementById('prop-val-label');
        const freqContainer = document.getElementById('prop-freq-container');
        const powerContainer = document.getElementById('prop-power-container');

        valContainer.classList.remove('hidden');
        freqContainer.classList.add('hidden');
        powerContainer.classList.add('hidden');

        if (comp.type === 'Resistor') {
            valLabel.textContent = 'Resistance (Ω):';
            document.getElementById('prop-val').value = comp.value;
        } else if (comp.type === 'Capacitor') {
            valLabel.textContent = 'Capacitance (µF):';
            document.getElementById('prop-val').value = comp.value;
        } else if (comp.type === 'Inductor') {
            valLabel.textContent = 'Inductance (mH):';
            document.getElementById('prop-val').value = comp.value;
        } else if (comp.type === 'Battery') {
            valLabel.textContent = 'Voltage (V):';
            document.getElementById('prop-val').value = comp.value;
        } else if (comp.type === 'Transistor') {
            valLabel.textContent = 'Gain (Beta / hFE):';
            document.getElementById('prop-val').value = comp.value;
        } else if (comp.type === 'Transformer') {
            valLabel.textContent = 'Turns Ratio (Np/Ns):';
            document.getElementById('prop-val').value = comp.value;
        } else if (comp.type === 'Transmitter' || comp.type === 'Receiver' || comp.type === 'Jammer') {
            valContainer.classList.add('hidden');
            freqContainer.classList.remove('hidden');
            
            const freq = comp.properties.frequency || 433;
            document.getElementById('prop-freq').value = freq;
            document.getElementById('freq-display-val').textContent = freq;

            if (comp.type === 'Transmitter' || comp.type === 'Jammer') {
                powerContainer.classList.remove('hidden');
                const power = comp.properties.power || 100;
                document.getElementById('prop-power').value = power;
                document.getElementById('power-display-val').textContent = power;
            }
        } else {
            // LED, Switch, Ground, Logic Gates don't need basic value edit
            valContainer.classList.add('hidden');
        }

        this.updateSidebarProperties();
    }

    updateSidebarProperties() {
        const comp = this.selectedComponent;
        if (!comp) return;

        const infoGrid = document.getElementById('info-state-values');
        infoGrid.innerHTML = '';

        // Add dynamic live state info (Voltage, Current)
        const addStateItem = (label, val) => {
            const item = document.createElement('div');
            item.className = 'state-item';
            item.innerHTML = `<span class="state-label">${label}</span><span class="state-val">${val}</span>`;
            infoGrid.appendChild(item);
        };

        if (comp.state) {
            if (comp.state.voltage !== undefined) {
                addStateItem('Voltage', `${comp.state.voltage.toFixed(2)} V`);
            }
            if (comp.state.current !== undefined) {
                // display mA for low current
                const absCurrent = Math.abs(comp.state.current);
                const unit = absCurrent < 0.1 ? 'mA' : 'A';
                const multiplier = absCurrent < 0.1 ? 1000 : 1;
                addStateItem('Current', `${(comp.state.current * multiplier).toFixed(1)} ${unit}`);
            }

            if (comp.type === 'Transmitter') {
                addStateItem('TX Active', comp.state.active ? 'Yes' : 'No');
            } else if (comp.type === 'Receiver') {
                addStateItem('Signal', `${(comp.state.signalStrength * 100).toFixed(0)}%`);
                addStateItem('Jammed', comp.state.isJammed ? 'YES ⚡' : 'No');
            } else if (comp.type === 'ReedSwitch') {
                addStateItem('Contact', comp.properties.isOpen ? 'OPEN' : 'CLOSED 🧲');
            }
        }
    }

    // --- BOM EXPORTER ---

    exportBOM() {
        if (this.components.length === 0) {
            alert("No components placed!");
            return;
        }

        // Group components by type & value
        const list = {};
        this.components.forEach(comp => {
            const valStr = comp.value ? `${comp.value}` : 'N/A';
            const key = `${comp.type}_${valStr}`;
            if (!list[key]) {
                list[key] = {
                    type: comp.type,
                    value: valStr,
                    quantity: 0,
                    designators: []
                };
            }
            list[key].quantity++;
            list[key].designators.push(comp.name);
        });

        // Format CSV
        let csv = 'Component,Value,Quantity,Designators\n';
        Object.values(list).forEach(item => {
            csv += `"${item.type}","${item.value}",${item.quantity},"${item.designators.join(', ')}"\n`;
        });

        // Trigger browser download
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.setAttribute('download', 'bill_of_materials.csv');
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }

    // --- PCB SVG EXPORTER ---

    exportPCB_SVG() {
        if (this.components.length === 0) {
            alert("No components on board!");
            return;
        }

        // Calculate bounding box of the components/traces
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        this.components.forEach(c => {
            const w = c.footprint.width;
            const h = c.footprint.height;
            minX = Math.min(minX, c.x - w/2);
            minY = Math.min(minY, c.y - h/2);
            maxX = Math.max(maxX, c.x + w/2);
            maxY = Math.max(maxY, c.y + h/2);
        });
        this.pcbTraces.forEach(t => {
            t.points.forEach(p => {
                minX = Math.min(minX, p.x);
                minY = Math.min(minY, p.y);
                maxX = Math.max(maxX, p.x);
                maxY = Math.max(maxY, p.y);
            });
        });

        const margin = 20;
        minX -= margin; minY -= margin;
        maxX += margin; maxY += margin;
        
        const width = maxX - minX;
        const height = maxY - minY;

        // Generate SVG string separating Copper, Silkscreen layers
        let svg = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg width="${width}" height="${height}" viewBox="${minX} ${minY} ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
    <!-- Board Edge Outline -->
    <rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="#0a0d14" stroke="#00f0ff" stroke-width="2"/>
    
    <!-- COPPER LAYER (Green/Gold traces and pads) -->
    <g id="Copper_Layer">
        <!-- Copper Traces -->
        ${this.pcbTraces.map(trace => {
            if (trace.points.length < 2) return '';
            const pathData = `M ${trace.points[0].x} ${trace.points[0].y} ` + 
                             trace.points.slice(1).map(p => `L ${p.x} ${p.y}`).join(' ');
            return `<path d="${pathData}" fill="none" stroke="#22c55e" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />`;
        }).join('\n        ')}

        <!-- Component Solder Pads -->
        ${this.components.map(comp => {
            return comp.footprint.pads.map(pad => {
                const padCoords = comp.getPadCoords(pad.id);
                return `<circle cx="${padCoords.x}" cy="${padCoords.y}" r="${pad.diameter/2}" fill="#d97706" stroke="#ffffff" stroke-width="0.5"/>
                        <circle cx="${padCoords.x}" cy="${padCoords.y}" r="${pad.diameter/4}" fill="#0a0d14" />`;
            }).join('\n        ');
        }).join('\n        ')}
    </g>

    <!-- SILKSCREEN LAYER (White component markings and lettering) -->
    <g id="Silkscreen_Layer">
        ${this.components.map(comp => {
            // Draw silkscreen lines rotated around component center
            const angle = comp.rotation;
            return `<g transform="translate(${comp.x}, ${comp.y}) rotate(${angle})">
                ${comp.footprint.silkscreen.map(draw => {
                    if (draw.shape === 'rect') {
                        return `<rect x="${draw.relX}" y="${draw.relY}" width="${draw.w}" height="${draw.h}" fill="none" stroke="#ffffff" stroke-width="1"/>`;
                    } else if (draw.shape === 'circle') {
                        return `<circle cx="${draw.relX}" cy="${draw.relY}" r="${draw.r}" fill="none" stroke="#ffffff" stroke-width="1"/>`;
                    } else if (draw.shape === 'line') {
                        return `<line x1="${draw.relX1}" y1="${draw.relY1}" x2="${draw.relX2}" y2="${draw.relY2}" stroke="#ffffff" stroke-width="1"/>`;
                    }
                    return '';
                }).join('\n                ')}
                <!-- Reference Designator Text -->
                <text x="0" y="${-comp.footprint.height/2 - 4}" fill="#ffffff" font-family="monospace" font-size="8" text-anchor="middle">${comp.name}</text>
            </g>`;
        }).join('\n        ')}
    </g>
</svg>`;

        // Trigger browser download
        const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.setAttribute('download', 'pcb_layout_design.svg');
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }

    // --- PRE-LOADED SAMPLE CIRCUIT FOR DEMONSTRATION ---

    loadSampleCircuit() {
        console.log("Loading sample RF/Magnetics/LED circuit...");
        
        // 1. Place components for wireless system
        const battery = createComponent('Battery', 200, 160); battery.value = 9;
        const sw = createComponent('Switch', 320, 160); sw.properties.isOpen = false;
        const tx = createComponent('Transmitter', 440, 160); tx.properties.frequency = 433;
        const gnd = createComponent('Ground', 200, 260);

        // Connect battery -> switch -> transmitter VCC
        this.addComponent(battery);
        this.addComponent(sw);
        this.addComponent(tx);
        this.addComponent(gnd);

        // Ground connections
        const gnd2 = createComponent('Ground', 440, 260);
        this.addComponent(gnd2);

        // Wire battery V- to GND, V+ to switch
        this.addWire({ comp: battery, pin: battery.pins[1], index: 1 }, { comp: gnd, pin: gnd.pins[0], index: 0 }); // V- to Ground
        this.addWire({ comp: battery, pin: battery.pins[0], index: 0 }, { comp: sw, pin: sw.pins[0], index: 0 }); // V+ to Switch A
        
        // Wire switch B to TX VCC & TX IN (so it transmits high signal when turned on!)
        this.addWire({ comp: sw, pin: sw.pins[1], index: 1 }, { comp: tx, pin: tx.pins[0], index: 0 }); // Switch B to VCC
        this.addWire({ comp: tx, pin: tx.pins[0], index: 0 }, { comp: tx, pin: tx.pins[2], index: 2 }); // VCC to IN (jumper)
        this.addWire({ comp: tx, pin: tx.pins[1], index: 1 }, { comp: gnd2, pin: gnd2.pins[0], index: 0 }); // TX GND to GND

        // 2. Place components for RF Receiver
        const rx = createComponent('Receiver', 640, 160); rx.properties.frequency = 433;
        const led = createComponent('LED', 760, 160);
        const res = createComponent('Resistor', 760, 240); res.value = 330; // 330 ohm current limiting resistor
        const gnd3 = createComponent('Ground', 760, 320);

        this.addComponent(rx);
        this.addComponent(led);
        this.addComponent(res);
        this.addComponent(gnd3);

        // Ground connections for Receiver
        const gnd4 = createComponent('Ground', 640, 260);
        this.addComponent(gnd4);

        // Receiver connections
        // Connect Battery voltage to Receiver VCC (use a small 5V line or pretend TX voltage activates it)
        // For simulation simplicity, we hook Receiver VCC directly to a 9V battery
        const rxBattery = createComponent('Battery', 560, 80); rxBattery.value = 5;
        this.addComponent(rxBattery);
        
        this.addWire({ comp: rxBattery, pin: rxBattery.pins[0], index: 0 }, { comp: rx, pin: rx.pins[0], index: 0 }); // RX VCC
        this.addWire({ comp: rxBattery, pin: rxBattery.pins[1], index: 1 }, { comp: gnd4, pin: gnd4.pins[0], index: 0 }); // RX battery V-
        this.addWire({ comp: rx, pin: rx.pins[1], index: 1 }, { comp: gnd4, pin: gnd4.pins[0], index: 0 }); // RX GND
        
        // Connect Receiver OUT to LED Anode, Cathode to Resistor, Resistor to Ground
        this.addWire({ comp: rx, pin: rx.pins[2], index: 2 }, { comp: led, pin: led.pins[0], index: 0 }); // RX OUT to LED Anode
        this.addWire({ comp: led, pin: led.pins[1], index: 1 }, { comp: res, pin: res.pins[0], index: 0 }); // LED Cathode to Resistor A
        this.addWire({ comp: res, pin: res.pins[1], index: 1 }, { comp: gnd3, pin: gnd3.pins[0], index: 0 }); // Resistor B to Ground

        // 3. Place an RF Jammer nearby (unwired/turned off initially)
        const jammer = createComponent('Jammer', 460, 380); jammer.properties.frequency = 433; jammer.properties.power = 250;
        const jamBat = createComponent('Battery', 360, 380); jamBat.value = 9;
        const jamSw = createComponent('Switch', 360, 460); jamSw.properties.isOpen = true; // Switch open initially
        const jamGnd = createComponent('Ground', 360, 520);

        this.addComponent(jammer);
        this.addComponent(jamBat);
        this.addComponent(jamSw);
        this.addComponent(jamGnd);

        // Jammer wiring
        this.addWire({ comp: jamBat, pin: jamBat.pins[1], index: 1 }, { comp: jamGnd, pin: jamGnd.pins[0], index: 0 }); // Battery V-
        this.addWire({ comp: jamBat, pin: jamBat.pins[0], index: 0 }, { comp: jamSw, pin: jamSw.pins[0], index: 0 }); // Battery V+ to Switch A
        this.addWire({ comp: jamSw, pin: jamSw.pins[1], index: 1 }, { comp: jammer, pin: jammer.pins[0], index: 0 }); // Switch B to Jammer VCC
        this.addWire({ comp: jammer, pin: jammer.pins[1], index: 1 }, { comp: jamGnd, pin: jamGnd.pins[0], index: 0 }); // Jammer GND to GND

        this.recalculateNets();
    }
}

// Start app
window.addEventListener('load', () => {
    window.app = new App();
});
