// Electronic Component Models & Footprints

// Helper to rotate relative pin coordinates based on component rotation angle
export function rotatePoint(x, y, angle) {
    const normAngle = ((angle % 360) + 360) % 360;
    switch (normAngle) {
        case 90:
            return { x: -y, y: x };
        case 180:
            return { x: -x, y: -y };
        case 270:
            return { x: y, y: -x };
        case 0:
        default:
            return { x, y };
    }
}

export class Component {
    constructor(type, id, x, y) {
        this.type = type;
        this.id = id;
        this.name = `${type}_${id.substring(0, 4)}`;
        this.x = x;
        this.y = y;
        this.rotation = 0; // 0, 90, 180, 270 degrees
        
        // Pins: array of { id, label, relX, relY }
        this.pins = [];
        
        // Simulation parameters
        this.value = 0; // Primary value (resistance, voltage, capacitance, etc.)
        this.properties = {}; // Custom properties
        
        // Simulation states (voltage, current, etc.)
        this.state = {};
        
        // PCB footprint settings
        this.footprint = {
            width: 40,
            height: 30,
            pads: [], // list of { id, relX, relY, diameter }
            silkscreen: [] // drawings: { shape: 'rect'|'circle'|'line', x, y, r, w, h }
        };
        
        this.init();
    }

    init() {
        // To be overridden by subclasses
    }

    // Get absolute pin coordinates based on current component x, y, and rotation
    getPinCoords(pinIndex) {
        const pin = this.pins[pinIndex];
        if (!pin) return { x: this.x, y: this.y };
        
        const rotated = rotatePoint(pin.relX, pin.relY, this.rotation);
        return {
            x: this.x + rotated.x,
            y: this.y + rotated.y
        };
    }

    // Get PCB absolute pad coordinates
    getPadCoords(padId) {
        const pad = this.footprint.pads.find(p => p.id === padId);
        if (!pad) return { x: this.x, y: this.y };
        
        const rotated = rotatePoint(pad.relX, pad.relY, this.rotation);
        return {
            x: this.x + rotated.x,
            y: this.y + rotated.y
        };
    }

    rotate() {
        this.rotation = (this.rotation + 90) % 360;
    }

    serialize() {
        return {
            type: this.type,
            id: this.id,
            name: this.name,
            x: this.x,
            y: this.y,
            rotation: this.rotation,
            value: this.value,
            properties: { ...this.properties }
        };
    }
}

// Resistor Component
export class Resistor extends Component {
    init() {
        this.name = `R_${this.id.substring(0, 4)}`;
        this.value = 1000; // 1k Ohm
        this.pins = [
            { id: '1', label: 'A', relX: -30, relY: 0 },
            { id: '2', label: 'B', relX: 30, relY: 0 }
        ];
        this.footprint = {
            width: 40,
            height: 16,
            pads: [
                { id: '1', relX: -20, relY: 0, diameter: 6 },
                { id: '2', relX: 20, relY: 0, diameter: 6 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -15, relY: -5, w: 30, h: 10 }
            ]
        };
    }
}

// Capacitor Component
export class Capacitor extends Component {
    init() {
        this.name = `C_${this.id.substring(0, 4)}`;
        this.value = 100; // 100 microFarad
        this.pins = [
            { id: '1', label: '+', relX: -20, relY: 0 },
            { id: '2', label: '-', relX: 20, relY: 0 }
        ];
        this.state = {
            charge: 0,      // Charge in Coulombs
            voltage: 0      // Voltage across capacitor (V)
        };
        this.footprint = {
            width: 24,
            height: 24,
            pads: [
                { id: '1', relX: -10, relY: 0, diameter: 6 },
                { id: '2', relX: 10, relY: 0, diameter: 6 }
            ],
            silkscreen: [
                { shape: 'circle', relX: 0, relY: 0, r: 8 },
                { shape: 'line', relX1: -4, relY1: -6, relX2: -4, relY2: 6 } // indicates positive/polarity outline
            ]
        };
    }
}

// Inductor Component (serves also as Electromagnet)
export class Inductor extends Component {
    init() {
        this.name = `L_${this.id.substring(0, 4)}`;
        this.value = 10; // 10 mH
        this.pins = [
            { id: '1', label: 'A', relX: -20, relY: 0 },
            { id: '2', label: 'B', relX: 20, relY: 0 }
        ];
        this.state = {
            current: 0,
            magneticField: 0 // Field strength generated
        };
        this.footprint = {
            width: 36,
            height: 16,
            pads: [
                { id: '1', relX: -16, relY: 0, diameter: 6 },
                { id: '2', relX: 16, relY: 0, diameter: 6 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -12, relY: -6, w: 24, h: 12 },
                { shape: 'line', relX1: -12, relY1: 0, relX2: 12, relY2: 0 }
            ]
        };
    }
}

// Potentiometer Component
export class Potentiometer extends Component {
    init() {
        this.name = `POT_${this.id.substring(0, 4)}`;
        this.value = 10000; // 10k Ohm max
        this.properties = {
            wiper: 0.5 // Wiper position from 0 to 1
        };
        this.pins = [
            { id: '1', label: 'CW', relX: -20, relY: -10 },
            { id: '2', label: 'WIP', relX: 0, relY: 10 },
            { id: '3', label: 'CCW', relX: 20, relY: -10 }
        ];
        this.footprint = {
            width: 30,
            height: 30,
            pads: [
                { id: '1', relX: -10, relY: -8, diameter: 5 },
                { id: '2', relX: 0, relY: 8, diameter: 5 },
                { id: '3', relX: 10, relY: -8, diameter: 5 }
            ],
            silkscreen: [
                { shape: 'circle', relX: 0, relY: -2, r: 10 },
                { shape: 'rect', relX: -12, relY: -12, w: 24, h: 24 }
            ]
        };
    }
}

// Battery Component
export class Battery extends Component {
    init() {
        this.name = `V_${this.id.substring(0, 4)}`;
        this.value = 9; // 9V
        this.pins = [
            { id: '1', label: '+', relX: 20, relY: 0 },
            { id: '2', label: '-', relX: -20, relY: 0 }
        ];
        this.footprint = {
            width: 40,
            height: 24,
            pads: [
                { id: '1', relX: 15, relY: 0, diameter: 7 }, // terminal blocks or snap pads
                { id: '2', relX: -15, relY: 0, diameter: 7 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -18, relY: -10, w: 36, h: 20 }
            ]
        };
    }
}

// Ground Component
export class Ground extends Component {
    init() {
        this.name = `GND_${this.id.substring(0, 4)}`;
        this.value = 0; // 0V reference
        this.pins = [
            { id: '1', label: 'GND', relX: 0, relY: -20 }
        ];
        this.footprint = {
            width: 20,
            height: 20,
            pads: [
                { id: '1', relX: 0, relY: -6, diameter: 6 }
            ],
            silkscreen: [
                { shape: 'line', relX1: -8, relY1: 0, relX2: 8, relY2: 0 },
                { shape: 'line', relX1: -5, relY1: 4, relX2: 5, relY2: 4 },
                { shape: 'line', relX1: -2, relY1: 8, relX2: 2, relY2: 8 }
            ]
        };
    }
}

// Switch Component
export class Switch extends Component {
    init() {
        this.name = `SW_${this.id.substring(0, 4)}`;
        this.value = 0; // 0 = open, 1 = closed
        this.properties = {
            isOpen: true
        };
        this.pins = [
            { id: '1', label: 'A', relX: -20, relY: 0 },
            { id: '2', label: 'B', relX: 20, relY: 0 }
        ];
        this.footprint = {
            width: 32,
            height: 24,
            pads: [
                { id: '1', relX: -12, relY: 0, diameter: 6 },
                { id: '2', relX: 12, relY: 0, diameter: 6 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -8, relY: -8, w: 16, h: 16 }
            ]
        };
    }
}

// LED Component
export class LED extends Component {
    init() {
        this.name = `D_LED_${this.id.substring(0, 4)}`;
        this.value = 2.0; // Forward voltage threshold (Volts)
        this.properties = {
            glowColor: '#39ff14' // neon green
        };
        this.pins = [
            { id: '1', label: 'A', relX: -20, relY: 0 }, // Anode (positive)
            { id: '2', label: 'K', relX: 20, relY: 0 }  // Cathode (negative)
        ];
        this.state = {
            current: 0,
            brightness: 0 // 0 to 1
        };
        this.footprint = {
            width: 24,
            height: 24,
            pads: [
                { id: '1', relX: -5, relY: 0, diameter: 5 }, // cathode pad usually has flat outline
                { id: '2', relX: 5, relY: 0, diameter: 5 }
            ],
            silkscreen: [
                { shape: 'circle', relX: 0, relY: 0, r: 9 },
                { shape: 'line', relX1: 8, relY1: -6, relX2: 8, relY2: 6 } // Flat side indicator
            ]
        };
    }
}

// Transistor Component (NPN Switch/Amplifier)
export class Transistor extends Component {
    init() {
        this.name = `Q_${this.id.substring(0, 4)}`;
        this.value = 100; // Beta (current gain)
        this.pins = [
            { id: '1', label: 'C', relX: 20, relY: -20 }, // Collector
            { id: '2', label: 'B', relX: -20, relY: 0 },  // Base
            { id: '3', label: 'E', relX: 20, relY: 20 }   // Emitter
        ];
        this.state = {
            ib: 0, // base current
            ic: 0, // collector current
            vbe: 0,
            vce: 0
        };
        this.footprint = {
            width: 24,
            height: 24,
            pads: [
                { id: '1', relX: 8, relY: -8, diameter: 5 }, // collector
                { id: '2', relX: -8, relY: 0, diameter: 5 },  // base
                { id: '3', relX: 8, relY: 8, diameter: 5 }    // emitter
            ],
            silkscreen: [
                { shape: 'circle', relX: 0, relY: 0, r: 10 } // TO-92 circle outline
            ]
        };
    }
}

// RF Transmitter Component
export class Transmitter extends Component {
    init() {
        this.name = `TX_${this.id.substring(0, 4)}`;
        this.value = 433; // Default 433 MHz
        this.properties = {
            frequency: 433,
            power: 100,
            message: 'HELLO ELECTROTYPE\n' // UART serial text payload
        };
        this.pins = [
            { id: '1', label: 'VCC', relX: -20, relY: -10 },
            { id: '2', label: 'GND', relX: -20, relY: 10 },
            { id: '3', label: 'IN',  relX: 20,  relY: 0 }  // Signal to transmit
        ];
        this.state = {
            active: false,
            signalValue: 0,
            temperature: 20,
            uart: { charIndex: 0, charTimer: 0, currentChar: 'H' }
        };
        this.footprint = {
            width: 48,
            height: 32,
            pads: [
                { id: '1', relX: -20, relY: -10, diameter: 5 },
                { id: '2', relX: -20, relY: 10, diameter: 5 },
                { id: '3', relX: 20, relY: 0, diameter: 5 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -22, relY: -14, w: 44, h: 28 },
                { shape: 'line', relX1: 15, relY1: -10, relX2: 15, relY2: -25 } // Antenna mark on silkscreen
            ]
        };
    }
}

// RF Receiver Component
export class Receiver extends Component {
    init() {
        this.name = `RX_${this.id.substring(0, 4)}`;
        this.value = 433; // Default 433 MHz
        this.properties = {
            frequency: 433
        };
        this.pins = [
            { id: '1', label: 'VCC', relX: -20, relY: -10 },
            { id: '2', label: 'GND', relX: -20, relY: 10 },
            { id: '3', label: 'OUT', relX: 20,  relY: 0 }  // Output signal
        ];
        this.state = {
            signalStrength: 0,
            receivedValue: 0,
            isJammed: false,
            temperature: 20,
            uart: { log: '', charTimer: 0 }
        };
        this.footprint = {
            width: 48,
            height: 32,
            pads: [
                { id: '1', relX: -20, relY: -10, diameter: 5 },
                { id: '2', relX: -20, relY: 10, diameter: 5 },
                { id: '3', relX: 20, relY: 0, diameter: 5 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -22, relY: -14, w: 44, h: 28 },
                { shape: 'line', relX1: 15, relY1: -10, relX2: 15, relY2: -25 }
            ]
        };
    }
}

// RF Jammer Component
export class Jammer extends Component {
    init() {
        this.name = `JAM_${this.id.substring(0, 4)}`;
        this.value = 433; // Central Jamming Frequency (MHz)
        this.properties = {
            frequency: 433,
            power: 250 // 250 mW power
        };
        this.pins = [
            { id: '1', label: 'VCC', relX: -20, relY: -10 },
            { id: '2', label: 'GND', relX: -20, relY: 10 }
        ];
        this.state = {
            active: false
        };
        this.footprint = {
            width: 40,
            height: 30,
            pads: [
                { id: '1', relX: -16, relY: -8, diameter: 5 },
                { id: '2', relX: -16, relY: 8, diameter: 5 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -18, relY: -12, w: 36, h: 24 },
                { shape: 'circle', relX: 10, relY: 0, r: 4 } // cooling slot outline
            ]
        };
    }
}

// Transformer Component
export class Transformer extends Component {
    init() {
        this.name = `T_${this.id.substring(0, 4)}`;
        this.value = 1.0; // Turns ratio (Np / Ns)
        this.pins = [
            { id: '1', label: 'P1', relX: -20, relY: -20 }, // Primary Input 1
            { id: '2', label: 'P2', relX: -20, relY: 20 },  // Primary Input 2
            { id: '3', label: 'S1', relX: 20,  relY: -20 }, // Secondary Output 1
            { id: '4', label: 'S2', relX: 20,  relY: 20 }   // Secondary Output 2
        ];
        this.state = {
            primaryVoltage: 0,
            secondaryVoltage: 0,
            primaryCurrent: 0,
            secondaryCurrent: 0
        };
        this.footprint = {
            width: 48,
            height: 48,
            pads: [
                { id: '1', relX: -16, relY: -16, diameter: 6 },
                { id: '2', relX: -16, relY: 16, diameter: 6 },
                { id: '3', relX: 16, relY: -16, diameter: 6 },
                { id: '4', relX: 16, relY: 16, diameter: 6 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -14, relY: -20, w: 28, h: 40 },
                { shape: 'rect', relX: -4, relY: -16, w: 8, h: 32 } // magnetic core outline
            ]
        };
    }
}

// Reed Switch Component (Magnetic Switch)
export class ReedSwitch extends Component {
    init() {
        this.name = `REED_${this.id.substring(0, 4)}`;
        this.value = 0.5; // Threshold magnetic field strength to trigger
        this.properties = {
            isOpen: true
        };
        this.pins = [
            { id: '1', label: 'A', relX: -30, relY: 0 },
            { id: '2', label: 'B', relX: 30, relY: 0 }
        ];
        this.state = {
            magneticFluxDetected: 0
        };
        this.footprint = {
            width: 48,
            height: 16,
            pads: [
                { id: '1', relX: -20, relY: 0, diameter: 6 },
                { id: '2', relX: 20, relY: 0, diameter: 6 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -15, relY: -5, w: 30, h: 10 }, // glass envelope
                { shape: 'line', relX1: -12, relY1: 0, relX2: -2, relY2: 0 }, // contacts
                { shape: 'line', relX1: 2, relY1: 0, relX2: 12, relY2: 0 }
            ]
        };
    }
}

// Digital AND Gate
export class ANDGate extends Component {
    init() {
        this.name = `U_AND_${this.id.substring(0, 4)}`;
        this.pins = [
            { id: '1', label: 'IN_A', relX: -20, relY: -10 },
            { id: '2', label: 'IN_B', relX: -20, relY: 10 },
            { id: '3', label: 'OUT',  relX: 20,  relY: 0 }
        ];
        this.footprint = {
            width: 32,
            height: 24,
            pads: [
                { id: '1', relX: -10, relY: -8, diameter: 4 },
                { id: '2', relX: -10, relY: 8, diameter: 4 },
                { id: '3', relX: 10, relY: 0, diameter: 4 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -8, relY: -10, w: 16, h: 20 }
            ]
        };
    }
}

// Digital OR Gate
export class ORGate extends Component {
    init() {
        this.name = `U_OR_${this.id.substring(0, 4)}`;
        this.pins = [
            { id: '1', label: 'IN_A', relX: -20, relY: -10 },
            { id: '2', label: 'IN_B', relX: -20, relY: 10 },
            { id: '3', label: 'OUT',  relX: 20,  relY: 0 }
        ];
        this.footprint = {
            width: 32,
            height: 24,
            pads: [
                { id: '1', relX: -10, relY: -8, diameter: 4 },
                { id: '2', relX: -10, relY: 8, diameter: 4 },
                { id: '3', relX: 10, relY: 0, diameter: 4 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -8, relY: -10, w: 16, h: 20 }
            ]
        };
    }
}

// Digital NOT Gate
export class NOTGate extends Component {
    init() {
        this.name = `U_NOT_${this.id.substring(0, 4)}`;
        this.pins = [
            { id: '1', label: 'IN',  relX: -20, relY: 0 },
            { id: '2', label: 'OUT', relX: 20,  relY: 0 }
        ];
        this.footprint = {
            width: 32,
            height: 20,
            pads: [
                { id: '1', relX: -10, relY: 0, diameter: 4 },
                { id: '2', relX: 10, relY: 0, diameter: 4 }
            ],
            silkscreen: [
                { shape: 'rect', relX: -8, relY: -8, w: 16, h: 16 }
            ]
        };
    }
}

// 555 Timer IC
export class Timer555 extends Component {
    init() {
        this.name = `U555_${this.id.substring(0, 4)}`;
        this.value = 0;
        this.pins = [
            { id: '1', label: 'GND',    relX: -40, relY: 24  },
            { id: '2', label: 'TRIG',   relX: -40, relY: 8   },
            { id: '3', label: 'OUT',    relX: 40,  relY: 24  },
            { id: '4', label: 'RESET',  relX: 40,  relY: 8   },
            { id: '5', label: 'CTRL',   relX: 40,  relY: -8  },
            { id: '6', label: 'THRESH', relX: -40, relY: -8  },
            { id: '7', label: 'DISCH',  relX: -40, relY: -24 },
            { id: '8', label: 'VCC',    relX: 40,  relY: -24 },
        ];
        this.state = {
            latch: false,
            output: 0,
            dischargeLow: false,
            temperature: 20,
            voltage: 0,
            current: 0
        };
        this.footprint = {
            width: 64, height: 52,
            pads: [
                { id: '1', relX: -24, relY: 18,  diameter: 6 },
                { id: '2', relX: -24, relY: 6,   diameter: 6 },
                { id: '3', relX: 24,  relY: 18,  diameter: 6 },
                { id: '4', relX: 24,  relY: 6,   diameter: 6 },
                { id: '5', relX: 24,  relY: -6,  diameter: 6 },
                { id: '6', relX: -24, relY: -6,  diameter: 6 },
                { id: '7', relX: -24, relY: -18, diameter: 6 },
                { id: '8', relX: 24,  relY: -18, diameter: 6 },
            ],
            silkscreen: [
                { shape: 'rect', relX: -30, relY: -24, w: 60, h: 48 },
                { shape: 'circle', relX: -26, relY: 0, r: 3 }
            ]
        };
    }
}

// 4017 Decade Counter IC
export class Counter4017 extends Component {
    init() {
        this.name = `U4017_${this.id.substring(0, 4)}`;
        this.value = 0;
        this.pins = [
            { id: 'clk', label: 'CLK',  relX: -50, relY: -30 },
            { id: 'inh', label: 'INH',  relX: -50, relY: -20 },
            { id: 'rst', label: 'RST',  relX: -50, relY: -10 },
            { id: 'gnd', label: 'GND',  relX: -50, relY: 0   },
            { id: 'q5',  label: 'Q5',   relX: -50, relY: 10  },
            { id: 'q6',  label: 'Q6',   relX: -50, relY: 20  },
            { id: 'q7',  label: 'Q7',   relX: -50, relY: 30  },
            { id: 'vcc', label: 'VCC',  relX: 50,  relY: -30 },
            { id: 'q0',  label: 'Q0',   relX: 50,  relY: -20 },
            { id: 'q1',  label: 'Q1',   relX: 50,  relY: -10 },
            { id: 'q2',  label: 'Q2',   relX: 50,  relY: 0   },
            { id: 'q3',  label: 'Q3',   relX: 50,  relY: 10  },
            { id: 'q4',  label: 'Q4',   relX: 50,  relY: 20  },
            { id: 'car', label: 'CARR', relX: 50,  relY: 30  },
        ];
        this.state = {
            count: 0,
            lastClk: 0,
            temperature: 20,
            voltage: 0,
            current: 0
        };
        this.footprint = {
            width: 80, height: 72,
            pads: [
                { id: 'clk', relX: -32, relY: -27, diameter: 5 },
                { id: 'inh', relX: -32, relY: -18, diameter: 5 },
                { id: 'rst', relX: -32, relY: -9,  diameter: 5 },
                { id: 'gnd', relX: -32, relY: 0,   diameter: 5 },
                { id: 'q5',  relX: -32, relY: 9,   diameter: 5 },
                { id: 'q6',  relX: -32, relY: 18,  diameter: 5 },
                { id: 'q7',  relX: -32, relY: 27,  diameter: 5 },
                { id: 'vcc', relX: 32,  relY: -27, diameter: 5 },
                { id: 'q0',  relX: 32,  relY: -18, diameter: 5 },
                { id: 'q1',  relX: 32,  relY: -9,  diameter: 5 },
                { id: 'q2',  relX: 32,  relY: 0,   diameter: 5 },
                { id: 'q3',  relX: 32,  relY: 9,   diameter: 5 },
                { id: 'q4',  relX: 32,  relY: 18,  diameter: 5 },
                { id: 'car', relX: 32,  relY: 27,  diameter: 5 },
            ],
            silkscreen: [
                { shape: 'rect', relX: -36, relY: -33, w: 72, h: 66 },
                { shape: 'circle', relX: -34, relY: 0, r: 3 }
            ]
        };
    }
}

// Factory function to create components easily
export function createComponent(type, x, y) {
    const id = Math.random().toString(36).substring(2, 10);
    switch (type) {
        case 'Resistor': return new Resistor(type, id, x, y);
        case 'Capacitor': return new Capacitor(type, id, x, y);
        case 'Inductor': return new Inductor(type, id, x, y);
        case 'Potentiometer': return new Potentiometer(type, id, x, y);
        case 'Battery': return new Battery(type, id, x, y);
        case 'Ground': return new Ground(type, id, x, y);
        case 'Switch': return new Switch(type, id, x, y);
        case 'LED': return new LED(type, id, x, y);
        case 'Transistor': return new Transistor(type, id, x, y);
        case 'Transmitter': return new Transmitter(type, id, x, y);
        case 'Receiver': return new Receiver(type, id, x, y);
        case 'Jammer': return new Jammer(type, id, x, y);
        case 'Transformer': return new Transformer(type, id, x, y);
        case 'ReedSwitch': return new ReedSwitch(type, id, x, y);
        case 'AND': return new ANDGate(type, id, x, y);
        case 'OR': return new ORGate(type, id, x, y);
        case 'NOT': return new NOTGate(type, id, x, y);
        case 'Timer555': return new Timer555(type, id, x, y);
        case 'Counter4017': return new Counter4017(type, id, x, y);
        default:
            console.error(`Unknown component type: ${type}`);
            return null;
    }
}
