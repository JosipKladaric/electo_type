// PCB Editor & Auto-Router Logic

export class PcbEditor {
    constructor(canvas, app) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.app = app;

        // Viewport transformations (synced or independent, let's keep it independent for layout comfort)
        this.panX = 0;
        this.panY = 0;
        this.zoom = 1.0;
        this.minZoom = 0.4;
        this.maxZoom = 3.0;

        // Interactive States
        this.isPanning = false;
        this.panStartX = 0;
        this.panStartY = 0;

        this.draggedFootprint = null; // Component reference
        this.dragOffsetX = 0;
        this.dragOffsetY = 0;

        // Trace drawing state
        this.activeTracePoints = null; // Array of {x, y}
        this.activeTraceNet = null;    // Net ID
        this.activeTraceStartPad = null; // { comp, padId }
        
        this.gridSize = 10; // 10px grid for PCB layout
        this.hoveredPad = null; // { comp, pad }

        this.initEvents();
    }

    resize(width, height) {
        this.canvas.width = width;
        this.canvas.height = height;
        if (this.panX === 0 && this.panY === 0) {
            this.panX = width / 2;
            this.panY = height / 2;
        }
    }

    screenToWorld(sx, sy) {
        return {
            x: (sx - this.panX) / this.zoom,
            y: (sy - this.panY) / this.zoom
        };
    }

    worldToScreen(wx, wy) {
        return {
            x: wx * this.zoom + this.panX,
            y: wy * this.zoom + this.panY
        };
    }

    initEvents() {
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
        const worldPos = this.screenToWorld(sx, sy);

        // Right/Middle click pan
        if (e.button === 2 || e.button === 1) {
            this.isPanning = true;
            this.panStartX = sx - this.panX;
            this.panStartY = sy - this.panY;
            return;
        }

        // Left Click
        if (e.button === 0) {
            // 1. If clicking a pad, start drawing copper trace
            if (this.hoveredPad) {
                const padCoords = this.hoveredPad.comp.getPadCoords(this.hoveredPad.pad.id);
                
                if (this.activeTracePoints) {
                    // Finish trace if clicking target pad
                    const targetPadNet = this.app.getPadNet(this.hoveredPad.comp.id, this.hoveredPad.pad.id);
                    if (targetPadNet && targetPadNet === this.activeTraceNet) {
                        this.activeTracePoints.push({ x: padCoords.x, y: padCoords.y });
                        this.app.pcbTraces.push({
                            netId: this.activeTraceNet,
                            points: [...this.activeTracePoints]
                        });
                        this.app.recalculatePcbConnections();
                    }
                    this.activeTracePoints = null;
                    this.activeTraceNet = null;
                    this.activeTraceStartPad = null;
                } else {
                    // Start trace
                    const netId = this.app.getPadNet(this.hoveredPad.comp.id, this.hoveredPad.pad.id);
                    if (netId) {
                        this.activeTraceNet = netId;
                        this.activeTracePoints = [{ x: padCoords.x, y: padCoords.y }];
                        this.activeTraceStartPad = this.hoveredPad;
                    }
                }
                return;
            }

            // Click on empty space while drawing: Add segment corner
            if (this.activeTracePoints) {
                const snappedX = Math.round(worldPos.x / this.gridSize) * this.gridSize;
                const snappedY = Math.round(worldPos.y / this.gridSize) * this.gridSize;
                this.activeTracePoints.push({ x: snappedX, y: snappedY });
                return;
            }

            // 2. Click on component body to drag footprint
            const hitComponent = this.findFootprintAt(worldPos.x, worldPos.y);
            if (hitComponent) {
                this.draggedFootprint = hitComponent;
                this.app.selectComponent(hitComponent);
                
                const snappedX = Math.round(worldPos.x / this.gridSize) * this.gridSize;
                const snappedY = Math.round(worldPos.y / this.gridSize) * this.gridSize;
                this.dragOffsetX = hitComponent.x - snappedX;
                this.dragOffsetY = hitComponent.y - snappedY;
                return;
            }

            // Click empty space: deselect
            this.app.selectComponent(null);
        }
    }

    handleMouseMove(e) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const worldPos = this.screenToWorld(sx, sy);

        if (this.isPanning) {
            this.panX = sx - this.panStartX;
            this.panY = sy - this.panStartY;
            return;
        }

        // Drag footprint
        if (this.draggedFootprint) {
            const snappedX = Math.round(worldPos.x / this.gridSize) * this.gridSize;
            const snappedY = Math.round(worldPos.y / this.gridSize) * this.gridSize;
            this.draggedFootprint.x = snappedX + this.dragOffsetX;
            this.draggedFootprint.y = snappedY + this.dragOffsetY;
            this.app.recalculatePcbConnections();
            return;
        }

        // Trace drawing preview node
        if (this.activeTracePoints) {
            this.previewPoint = {
                x: Math.round(worldPos.x / this.gridSize) * this.gridSize,
                y: Math.round(worldPos.y / this.gridSize) * this.gridSize
            };
        }

        this.checkPadHover(worldPos.x, worldPos.y);
    }

    handleMouseUp(e) {
        this.isPanning = false;
        this.draggedFootprint = null;
    }

    handleWheel(e) {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const mouseWorld = this.screenToWorld(sx, sy);

        const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
        this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * zoomFactor));

        this.panX = sx - mouseWorld.x * this.zoom;
        this.panY = sy - mouseWorld.y * this.zoom;
    }

    handleKeyDown(e) {
        if (e.key === 'Escape') {
            this.activeTracePoints = null;
            this.activeTraceNet = null;
            this.activeTraceStartPad = null;
        }

        if (e.key === 'r' || e.key === 'R') {
            if (this.app.selectedComponent) {
                this.app.selectedComponent.rotate();
                this.app.recalculatePcbConnections();
            }
        }

        if (e.key === 'Delete' || e.key === 'Backspace') {
            // Delete hovered/selected trace if any
            const hoverTraceIdx = this.findTraceAt(this.screenToWorld(this.canvas.width/2, this.canvas.height/2)); // Or mouse position
            // Simple trace deleting: delete all traces of selected net or delete closest trace
            // For now, we will clear all copper traces of the active net if Esc or Del is pressed while drawing, 
            // or let the user clear all traces. Let's write a simple close trace delete.
        }
    }

    findFootprintAt(wx, wy) {
        for (const comp of this.app.components) {
            const isRotated90 = (comp.rotation % 180) === 90;
            const w = isRotated90 ? comp.footprint.height : comp.footprint.width;
            const h = isRotated90 ? comp.footprint.width : comp.footprint.height;
            // Pad hit box bounds
            if (wx >= comp.x - w/2 && wx <= comp.x + w/2 &&
                wy >= comp.y - h/2 && wy <= comp.y + h/2) {
                return comp;
            }
        }
        return null;
    }

    checkPadHover(wx, wy) {
        this.hoveredPad = null;
        const hoverDist = 6;
        for (const comp of this.app.components) {
            for (const pad of comp.footprint.pads) {
                const padCoords = comp.getPadCoords(pad.id);
                const dist = Math.hypot(padCoords.x - wx, padCoords.y - wy);
                if (dist < hoverDist + pad.diameter/2) {
                    this.hoveredPad = { comp, pad };
                    return;
                }
            }
        }
    }

    findTraceAt(worldPos) {
        // Find trace near coordinate
        return -1;
    }

    clearTraces() {
        this.app.pcbTraces = [];
        this.app.recalculatePcbConnections();
    }

    // --- A* PCB AUTO-ROUTER ---
    autoRoute() {
        console.log("Starting Auto-Router...");
        
        // 1. Gather all connections that need routing (from the remaining rat's nest)
        const connectionsToRoute = [];
        this.app.nets.forEach(net => {
            const unrouted = this.app.pcbConnections.get(net.id);
            if (unrouted && unrouted.unroutedPairs) {
                unrouted.unroutedPairs.forEach(pair => {
                    connectionsToRoute.push({
                        netId: net.id,
                        from: pair.from, // { compId, padId }
                        to: pair.to      // { compId, padId }
                    });
                });
            }
        });

        if (connectionsToRoute.length === 0) {
            console.log("No unrouted nets found!");
            return;
        }

        // 2. Sort routing connections (shortest first to prevent wrapping blockages)
        connectionsToRoute.forEach(conn => {
            const c1 = this.app.components.find(c => c.id === conn.from.compId);
            const c2 = this.app.components.find(c => c.id === conn.to.compId);
            const p1 = c1.getPadCoords(conn.from.padId);
            const p2 = c2.getPadCoords(conn.to.padId);
            conn.length = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        });
        connectionsToRoute.sort((a, b) => a.length - b.length);

        // Define bounding box of routing grid
        // Find min/max component bounds with padded margins
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        this.app.components.forEach(c => {
            minX = Math.min(minX, c.x);
            minY = Math.min(minY, c.y);
            maxX = Math.max(maxX, c.x);
            maxY = Math.max(maxY, c.y);
        });

        const margin = 150;
        const gridMinX = Math.floor((minX - margin) / this.gridSize) * this.gridSize;
        const gridMinY = Math.floor((minY - margin) / this.gridSize) * this.gridSize;
        const gridMaxX = Math.ceil((maxX + margin) / this.gridSize) * this.gridSize;
        const gridMaxY = Math.ceil((maxY + margin) / this.gridSize) * this.gridSize;

        const cols = Math.round((gridMaxX - gridMinX) / this.gridSize);
        const rows = Math.round((gridMaxY - gridMinY) / this.gridSize);

        // Helper coordinate conversions
        const toGridX = (wx) => Math.round((wx - gridMinX) / this.gridSize);
        const toGridY = (wy) => Math.round((wy - gridMinY) / this.gridSize);
        const toWorldX = (gx) => gridMinX + gx * this.gridSize;
        const toWorldY = (gy) => gridMinY + gy * this.gridSize;

        // Build obstacle matrix
        // 0 = free, 1 = obstacle (other net pads / traces)
        const getObstacleGrid = (targetNetId) => {
            const grid = Array(cols).fill(null).map(() => new Uint8Array(rows));

            // Mark other net pads as obstacles
            this.app.components.forEach(comp => {
                comp.footprint.pads.forEach(pad => {
                    const padNet = this.app.getPadNet(comp.id, pad.id);
                    if (padNet && padNet !== targetNetId) {
                        const coords = comp.getPadCoords(pad.id);
                        const gx = toGridX(coords.x);
                        const gy = toGridY(coords.y);
                        // Block cell + neighboring cells based on pad diameter
                        const r = Math.ceil((pad.diameter / 2) / this.gridSize);
                        for (let dx = -r; dx <= r; dx++) {
                            for (let dy = -r; dy <= r; dy++) {
                                const nx = gx + dx;
                                const ny = gy + dy;
                                if (nx >= 0 && nx < cols && ny >= 0 && ny < rows) {
                                    grid[nx][ny] = 1;
                                }
                            }
                        }
                    }
                });
            });

            // Mark other net traces as obstacles
            this.app.pcbTraces.forEach(trace => {
                if (trace.netId !== targetNetId) {
                    for (let i = 0; i < trace.points.length - 1; i++) {
                        const p1 = trace.points[i];
                        const p2 = trace.points[i+1];
                        
                        // Rasterize trace segment onto grid
                        const gx1 = toGridX(p1.x);
                        const gy1 = toGridY(p1.y);
                        const gx2 = toGridX(p2.x);
                        const gy2 = toGridY(p2.y);
                        
                        this.rasterizeLine(gx1, gy1, gx2, gy2, (x, y) => {
                            if (x >= 0 && x < cols && y >= 0 && y < rows) {
                                grid[x][y] = 1;
                                // Add 1px trace thickness buffer
                                for (let dx = -1; dx <= 1; dx++) {
                                    for (let dy = -1; dy <= 1; dy++) {
                                        const nx = x + dx;
                                        const ny = y + dy;
                                        if (nx >= 0 && nx < cols && ny >= 0 && ny < rows) {
                                            grid[nx][ny] = 1;
                                        }
                                    }
                                }
                            }
                        });
                    }
                }
            });

            return grid;
        };

        // 3. Route each connection using A*
        let routedCount = 0;
        
        connectionsToRoute.forEach(conn => {
            const compFrom = this.app.components.find(c => c.id === conn.from.compId);
            const compTo = this.app.components.find(c => c.id === conn.to.compId);
            
            const startPt = compFrom.getPadCoords(conn.from.padId);
            const endPt = compTo.getPadCoords(conn.to.padId);

            const startX = toGridX(startPt.x);
            const startY = toGridY(startPt.y);
            const endX = toGridX(endPt.x);
            const endY = toGridY(endPt.y);

            const obstacles = getObstacleGrid(conn.netId);

            const path = this.findAStarPath(startX, startY, endX, endY, cols, rows, obstacles);
            if (path) {
                // Convert path back to world coordinates
                const tracePoints = path.map(pt => ({
                    x: toWorldX(pt.x),
                    y: toWorldY(pt.y)
                }));

                // Simplify path to minimize corners (orthogonal line segment extraction)
                const simplified = this.simplifyPath(tracePoints);

                this.app.pcbTraces.push({
                    netId: conn.netId,
                    points: simplified
                });
                
                routedCount++;
                // Re-evaluate connectivity so next iteration knows about it
                this.app.recalculatePcbConnections();
            } else {
                console.warn(`Could not route connection for net ${conn.netId}`);
            }
        });

        console.log(`Auto-Router complete! Routed ${routedCount}/${connectionsToRoute.length} connections.`);
    }

    // Rasterize lines on grid (Bresenham's algorithm helper)
    rasterizeLine(x0, y0, x1, y1, setPixel) {
        const dx = Math.abs(x1 - x0);
        const dy = Math.abs(y1 - y0);
        const sx = (x0 < x1) ? 1 : -1;
        const sy = (y0 < y1) ? 1 : -1;
        let err = dx - dy;

        while (true) {
            setPixel(x0, y0);
            if ((x0 === x1) && (y0 === y1)) break;
            const e2 = 2 * err;
            if (e2 > -dy) { err -= dy; x0 += sx; }
            if (e2 < dx) { err += dx; y0 += sy; }
        }
    }

    // A* Pathfinding Search
    findAStarPath(startX, startY, endX, endY, cols, rows, obstacles) {
        const openSet = [];
        const closedSet = new Uint8Array(cols * rows);

        const posToIdx = (x, y) => x * rows + y;

        const startNode = {
            x: startX,
            y: startY,
            g: 0,
            h: Math.abs(startX - endX) + Math.abs(startY - endY), // Manhattan distance
            f: 0,
            parent: null
        };
        startNode.f = startNode.h;
        openSet.push(startNode);

        const getNeighbors = (node) => {
            const neighbors = [];
            const dirs = [
                {x: 1, y: 0}, {x: -1, y: 0},
                {x: 0, y: 1}, {x: 0, y: -1}
            ];
            dirs.forEach(d => {
                const nx = node.x + d.x;
                const ny = node.y + d.y;
                if (nx >= 0 && nx < cols && ny >= 0 && ny < rows) {
                    // Allow endpoint even if marked as obstacle (since pad center is obstacle)
                    if (obstacles[nx][ny] === 0 || (nx === endX && ny === endY)) {
                        neighbors.push({x: nx, y: ny});
                    }
                }
            });
            return neighbors;
        };

        let iterations = 0;
        const maxIterations = 5000; // safety ceiling

        while (openSet.length > 0 && iterations++ < maxIterations) {
            // Find node with lowest F score
            let lowestIdx = 0;
            for (let i = 1; i < openSet.length; i++) {
                if (openSet[i].f < openSet[lowestIdx].f) {
                    lowestIdx = i;
                }
            }

            const current = openSet[lowestIdx];

            // Reached goal
            if (current.x === endX && current.y === endY) {
                const path = [];
                let curr = current;
                while (curr) {
                    path.push({x: curr.x, y: curr.y});
                    curr = curr.parent;
                }
                return path.reverse();
            }

            // Remove current from open set
            openSet.splice(lowestIdx, 1);
            closedSet[posToIdx(current.x, current.y)] = 1;

            const neighbors = getNeighbors(current);
            neighbors.forEach(neighbor => {
                const nIdx = posToIdx(neighbor.x, neighbor.y);
                if (closedSet[nIdx]) return;

                // Penalize turns to encourage straight orthogonal routing!
                let turnCost = 0;
                if (current.parent) {
                    const prevDirX = current.x - current.parent.x;
                    const prevDirY = current.y - current.parent.y;
                    const newDirX = neighbor.x - current.x;
                    const newDirY = neighbor.y - current.y;
                    if (prevDirX !== newDirX || prevDirY !== newDirY) {
                        turnCost = 4; // Turn penalty
                    }
                }

                const tentativeG = current.g + 1 + turnCost;

                // Check if already in openSet
                let openNode = openSet.find(n => n.x === neighbor.x && n.y === neighbor.y);
                if (!openNode) {
                    openNode = {
                        x: neighbor.x,
                        y: neighbor.y,
                        g: tentativeG,
                        h: Math.abs(neighbor.x - endX) + Math.abs(neighbor.y - endY),
                        f: 0,
                        parent: current
                    };
                    openNode.f = openNode.g + openNode.h;
                    openSet.push(openNode);
                } else if (tentativeG < openNode.g) {
                    openNode.g = tentativeG;
                    openNode.f = openNode.g + openNode.h;
                    openNode.parent = current;
                }
            });
        }

        return null; // Route failed
    }

    // Simplifies collinear segments: reduces arrays of points to essential endpoints
    simplifyPath(points) {
        if (points.length < 3) return points;
        const result = [points[0]];
        
        let lastPt = points[0];
        let currentDirX = points[1].x - points[0].x;
        let currentDirY = points[1].y - points[0].y;

        for (let i = 2; i < points.length; i++) {
            const nextPt = points[i];
            const dirX = nextPt.x - points[i-1].x;
            const dirY = nextPt.y - points[i-1].y;

            // If direction changed, add previous point as corner
            if (dirX !== currentDirX || dirY !== currentDirY) {
                result.push(points[i-1]);
                currentDirX = dirX;
                currentDirY = dirY;
            }
        }
        result.push(points[points.length - 1]);
        return result;
    }
}
