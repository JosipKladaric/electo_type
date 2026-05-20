// Schematic Editor View logic
import { createComponent } from './components.js';

export class Editor {
    constructor(canvas, app) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.app = app;

        // Viewport transformations (zoom & pan)
        this.panX = 0;
        this.panY = 0;
        this.zoom = 1.0;
        this.minZoom = 0.4;
        this.maxZoom = 3.0;

        // Dragging & Interaction State
        this.isPanning = false;
        this.panStartX = 0;
        this.panStartY = 0;

        this.draggedComponent = null;
        this.dragOffsetX = 0;
        this.dragOffsetY = 0;
        this.selectedComponent = null;
        
        // Wire drawing state
        this.activeWireStart = null; // { comp, pin, index }
        this.mouseWorldPos = { x: 0, y: 0 };
        this.hoveredPin = null;      // { comp, pin, index, x, y }
        this.hoveredWire = null;     // wire index
        
        this.gridSize = 20; // 20px grid
        this.initEvents();
    }

    resize(width, height) {
        this.canvas.width = width;
        this.canvas.height = height;
        // Center view initially
        if (this.panX === 0 && this.panY === 0) {
            this.panX = width / 2;
            this.panY = height / 2;
        }
    }

    // Convert screen coordinates to canvas world coordinates
    screenToWorld(sx, sy) {
        return {
            x: (sx - this.panX) / this.zoom,
            y: (sy - this.panY) / this.zoom
        };
    }

    // Convert world coordinates to screen coordinates
    worldToScreen(wx, wy) {
        return {
            x: wx * this.zoom + this.panX,
            y: wy * this.zoom + this.panY
        };
    }

    initEvents() {
        // Prevent default context menu
        this.canvas.addEventListener('contextmenu', e => e.preventDefault());

        this.canvas.addEventListener('mousedown', e => this.handleMouseDown(e));
        this.canvas.addEventListener('mousemove', e => this.handleMouseMove(e));
        this.canvas.addEventListener('mouseup', e => this.handleMouseUp(e));
        this.canvas.addEventListener('wheel', e => this.handleWheel(e), { passive: false });

        window.addEventListener('keydown', e => this.handleKeyDown(e));
    }

    handleMouseDown(e) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        this.mouseWorldPos = this.screenToWorld(sx, sy);

        // Right click or Middle click: Start panning
        if (e.button === 2 || e.button === 1) {
            this.isPanning = true;
            this.panStartX = sx - this.panX;
            this.panStartY = sy - this.panY;
            return;
        }

        // Left Click
        if (e.button === 0) {
            // 1. Check if placement mode is active
            if (this.app.placementType) {
                this.placeLibraryComponent(this.mouseWorldPos.x, this.mouseWorldPos.y);
                return;
            }

            // 2. Check if we clicked on a terminal pin to start/end a wire
            if (this.hoveredPin) {
                if (this.activeWireStart) {
                    // Check if we're not connecting to the same pin
                    if (this.activeWireStart.comp !== this.hoveredPin.comp || this.activeWireStart.pin !== this.hoveredPin.pin) {
                        this.app.addWire(this.activeWireStart, this.hoveredPin);
                    }
                    this.activeWireStart = null;
                } else {
                    this.activeWireStart = this.hoveredPin;
                }
                return;
            }

            // Cancel active wire drawing if we click in empty space
            if (this.activeWireStart) {
                this.activeWireStart = null;
                return;
            }

            // 3. Check if clicked a component
            const hitComponent = this.findComponentAt(this.mouseWorldPos.x, this.mouseWorldPos.y);
            if (hitComponent) {
                // Handle switches toggling directly on click
                if (hitComponent.type === 'Switch' && e.shiftKey) {
                    hitComponent.properties.isOpen = !hitComponent.properties.isOpen;
                    this.app.updateSidebarProperties();
                    return;
                }

                this.draggedComponent = hitComponent;
                this.selectedComponent = hitComponent;
                this.app.selectComponent(hitComponent);
                
                // Snap offset to grid
                const snappedX = Math.round(this.mouseWorldPos.x / this.gridSize) * this.gridSize;
                const snappedY = Math.round(this.mouseWorldPos.y / this.gridSize) * this.gridSize;
                this.dragOffsetX = hitComponent.x - snappedX;
                this.dragOffsetY = hitComponent.y - snappedY;
                return;
            }

            // 4. Check if clicked a wire to select/delete
            const hitWireIdx = this.findWireAt(this.mouseWorldPos.x, this.mouseWorldPos.y);
            if (hitWireIdx !== -1) {
                this.hoveredWire = hitWireIdx;
                this.selectedComponent = null;
                this.app.selectComponent(null); // Clear properties panel
                return;
            }

            // Clear selection if clicking empty workspace
            this.selectedComponent = null;
            this.hoveredWire = null;
            this.app.selectComponent(null);
        }
    }

    handleMouseMove(e) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        this.mouseWorldPos = this.screenToWorld(sx, sy);

        if (this.isPanning) {
            this.panX = sx - this.panStartX;
            this.panY = sy - this.panStartY;
            return;
        }

        // Dragging a component
        if (this.draggedComponent) {
            const snappedX = Math.round(this.mouseWorldPos.x / this.gridSize) * this.gridSize;
            const snappedY = Math.round(this.mouseWorldPos.y / this.gridSize) * this.gridSize;
            this.draggedComponent.x = snappedX + this.dragOffsetX;
            this.draggedComponent.y = snappedY + this.dragOffsetY;
            return;
        }

        // Check for pin hovering
        this.checkPinHover();

        // Check for wire hovering (only if not drawing a wire)
        if (!this.activeWireStart && !this.hoveredPin) {
            this.hoveredWire = this.findWireAt(this.mouseWorldPos.x, this.mouseWorldPos.y);
        } else {
            this.hoveredWire = -1;
        }
    }

    handleMouseUp(e) {
        this.isPanning = false;
        this.draggedComponent = null;
    }

    handleWheel(e) {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;

        // Coordinates before zoom
        const mouseWorld = this.screenToWorld(sx, sy);

        // Compute new zoom level
        const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
        this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * zoomFactor));

        // Adjust pan to zoom around the mouse cursor
        this.panX = sx - mouseWorld.x * this.zoom;
        this.panY = sy - mouseWorld.y * this.zoom;
    }

    handleKeyDown(e) {
        if (e.key === 'Escape') {
            this.activeWireStart = null;
            this.app.placementType = null;
            document.querySelectorAll('.lib-item').forEach(el => el.classList.remove('selected'));
        }

        if (e.key === 'r' || e.key === 'R') {
            if (this.selectedComponent) {
                this.selectedComponent.rotate();
            }
        }

        if (e.key === 'Delete' || e.key === 'Backspace') {
            if (this.selectedComponent) {
                this.app.deleteComponent(this.selectedComponent);
                this.selectedComponent = null;
            } else if (this.hoveredWire !== -1 && this.hoveredWire !== null) {
                this.app.deleteWire(this.hoveredWire);
                this.hoveredWire = -1;
            }
        }
    }

    // Helper functions to check interactions
    findComponentAt(wx, wy) {
        // Simple bounding box check (width ~ 50px, height ~ 50px around center)
        for (const comp of this.app.components) {
            const width = 40;
            const height = 40;
            if (wx >= comp.x - width/2 && wx <= comp.x + width/2 &&
                wy >= comp.y - height/2 && wy <= comp.y + height/2) {
                return comp;
            }
        }
        return null;
    }

    checkPinHover() {
        this.hoveredPin = null;
        const hoverThreshold = 10; // Pixels

        for (const comp of this.app.components) {
            for (let i = 0; i < comp.pins.length; i++) {
                const pinCoords = comp.getPinCoords(i);
                const dist = Math.hypot(pinCoords.x - this.mouseWorldPos.x, pinCoords.y - this.mouseWorldPos.y);
                if (dist < hoverThreshold) {
                    this.hoveredPin = {
                        comp,
                        pin: comp.pins[i],
                        index: i,
                        x: pinCoords.x,
                        y: pinCoords.y
                    };
                    return;
                }
            }
        }
    }

    findWireAt(wx, wy) {
        const threshold = 5;
        for (let i = 0; i < this.app.wires.length; i++) {
            const wire = this.app.wires[i];
            const p1 = wire.from.comp.getPinCoords(wire.from.index);
            const p2 = wire.to.comp.getPinCoords(wire.to.index);

            // Approximate the orthogonal segments of the wire
            // Heuristic matches rendering orthogonal segments:
            // segment 1: (x1, y1) -> (x2, y1) OR (x1, y2)
            // segment 2: corner -> (x2, y2)
            
            const dx = Math.abs(p2.x - p1.x);
            const dy = Math.abs(p2.y - p1.y);
            
            let cornerX, cornerY;
            if (dx > dy) {
                cornerX = p2.x;
                cornerY = p1.y;
            } else {
                cornerX = p1.x;
                cornerY = p2.y;
            }

            // Check distance to segment 1
            if (this.distToSegment(wx, wy, p1.x, p1.y, cornerX, cornerY) < threshold ||
                this.distToSegment(wx, wy, cornerX, cornerY, p2.x, p2.y) < threshold) {
                return i;
            }
        }
        return -1;
    }

    distToSegment(x, y, x1, y1, x2, y2) {
        const l2 = (x2 - x1)**2 + (y2 - y1)**2;
        if (l2 === 0) return Math.hypot(x - x1, y - y1);
        let t = ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / l2;
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(x - (x1 + t * (x2 - x1)), y - (y1 + t * (y2 - y1)));
    }

    placeLibraryComponent(wx, wy) {
        const snappedX = Math.round(wx / this.gridSize) * this.gridSize;
        const snappedY = Math.round(wy / this.gridSize) * this.gridSize;
        
        const newComp = createComponent(this.app.placementType, snappedX, snappedY);
        if (newComp) {
            this.app.addComponent(newComp);
            // Auto select newly placed component
            this.selectedComponent = newComp;
            this.app.selectComponent(newComp);
        }

        // Keep placing or clear? For ease, clear after placing unless Shift is held
        this.app.placementType = null;
        document.querySelectorAll('.lib-item').forEach(el => el.classList.remove('selected'));
    }
}
