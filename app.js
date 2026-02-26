/* ============================================================
   UML Use Case Diagram Designer — Application
   ============================================================
   A complete, production-quality UML use case diagram editor.
   Pure vanilla JS, SVG-based rendering, no dependencies.
   ============================================================ */

(function () {
'use strict';

// ─── CONFIGURATION ──────────────────────────────────────────
const CFG = {
    GRID: 20,
    GRID_MAJOR: 100,
    SNAP: true,
    MIN_ZOOM: 0.15,
    MAX_ZOOM: 4,
    ZOOM_STEP: 0.08,
    ZOOM_WHEEL_FACTOR: 0.001,
    ACTOR_W: 50,
    ACTOR_H: 70,
    ACTOR_HEAD_R: 11,
    USECASE_RX: 80,
    USECASE_RY: 35,
    BOUNDARY_MIN_W: 160,
    BOUNDARY_MIN_H: 120,
    BOUNDARY_W: 360,
    BOUNDARY_H: 300,
    HANDLE_SIZE: 7,
    DBLCLICK_MS: 350,
    HISTORY_LIMIT: 60,
    ARROW_SIZE: 10,
    CONN_HIT_WIDTH: 14,
};

// ─── STATE ──────────────────────────────────────────────────
let S = {
    elements: [],       // {id,type,x,y,text,...}
    connections: [],     // {id,type,fromId,toId}
    selected: new Set(), // element/connection ids
    tool: 'select',
    zoom: 1,
    panX: 0,
    panY: 0,
    showGrid: true,
    snapOn: true,
    darkMode: false,
    nextId: 1,
    // interaction flags
    dragging: false,
    panning: false,
    connecting: false,
    connectSource: null,
    rubberBand: false,
    resizing: false,
    resizeHandle: null,
    resizeElement: null,
    resizeStart: null,
    // drag bookkeeping
    dragStartX: 0,
    dragStartY: 0,
    dragOffsets: new Map(),
    // pan bookkeeping
    panStartX: 0,
    panStartY: 0,
    panOriginX: 0,
    panOriginY: 0,
    // rubber band
    rbStartX: 0,
    rbStartY: 0,
    // history
    history: [],
    historyIdx: -1,
    // editing
    editing: false,
    editTarget: null,
    // bend dragging (connection control point)
    bendDragging: false,
    bendConnId: null,
};

// ─── DOM CACHE ──────────────────────────────────────────────
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

let DOM = {};
function cacheDom() {
    DOM.app = $('#app');
    DOM.canvas = $('#canvas');
    DOM.canvasContainer = $('#canvas-container');
    DOM.transform = $('#canvas-transform');
    DOM.gridRect = $('#grid-rect');
    DOM.boundariesLayer = $('#boundaries-layer');
    DOM.connectionsLayer = $('#connections-layer');
    DOM.elementsLayer = $('#elements-layer');
    DOM.guidesLayer = $('#guides-layer');
    DOM.selectionRect = $('#selection-rect');
    DOM.connPreview = $('#connection-preview');
    DOM.connHint = $('#connection-hint');
    DOM.canvasEmpty = $('#canvas-empty');
    DOM.propertiesPanel = $('#properties-panel');
    DOM.panelToggle = $('#panel-toggle');
    DOM.panelTitle = $('#panel-title');
    DOM.panelContent = $('#panel-content');
    DOM.statusText = $('#status-text');
    DOM.statusCoords = $('#status-coords');
    DOM.elCount = $('#element-count');
    DOM.connCount = $('#connection-count');
    DOM.zoomLabel = $('#zoom-label');
    DOM.inlineEditor = $('#inline-editor');
    DOM.contextMenu = $('#context-menu');
    DOM.fileInput = $('#file-input');
    DOM.toastContainer = $('#toast-container');
    DOM.exportMenu = $('#export-menu');
    DOM.specModal = $('#spec-modal');
}

// ─── UTILITIES ──────────────────────────────────────────────
function uid() { return 'el_' + (S.nextId++); }

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

function snap(v) { return S.snapOn ? Math.round(v / CFG.GRID) * CFG.GRID : v; }

// Convert screen (mouse) coordinates to canvas (SVG) coordinates
function screenToCanvas(sx, sy) {
    const r = DOM.canvas.getBoundingClientRect();
    return {
        x: (sx - r.left - S.panX) / S.zoom,
        y: (sy - r.top - S.panY) / S.zoom,
    };
}

function canvasToScreen(cx, cy) {
    const r = DOM.canvas.getBoundingClientRect();
    return {
        x: cx * S.zoom + S.panX + r.left,
        y: cy * S.zoom + S.panY + r.top,
    };
}

function distance(x1, y1, x2, y2) {
    return Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2);
}

function deepClone(obj) { return JSON.parse(JSON.stringify(obj)); }

function svgNS(tag) { return document.createElementNS('http://www.w3.org/2000/svg', tag); }

// ─── HISTORY (UNDO / REDO) ─────────────────────────────────
function pushHistory() {
    // Truncate any future states
    S.history = S.history.slice(0, S.historyIdx + 1);
    S.history.push({
        elements: deepClone(S.elements),
        connections: deepClone(S.connections),
        nextId: S.nextId,
    });
    if (S.history.length > CFG.HISTORY_LIMIT) S.history.shift();
    S.historyIdx = S.history.length - 1;
    updateUndoRedoButtons();
}

function undo() {
    if (S.historyIdx <= 0) return;
    S.historyIdx--;
    restoreHistory();
    toast('Undo', 'info');
}

function redo() {
    if (S.historyIdx >= S.history.length - 1) return;
    S.historyIdx++;
    restoreHistory();
    toast('Redo', 'info');
}

function restoreHistory() {
    const snap = S.history[S.historyIdx];
    S.elements = deepClone(snap.elements);
    S.connections = deepClone(snap.connections);
    S.nextId = snap.nextId;
    S.selected.clear();
    renderAll();
    updatePanel();
    updateUndoRedoButtons();
    updateCounts();
}

function updateUndoRedoButtons() {
    const u = $('#btn-undo');
    const r = $('#btn-redo');
    if (u) u.disabled = S.historyIdx <= 0;
    if (r) r.disabled = S.historyIdx >= S.history.length - 1;
}

// ─── ELEMENT CRUD ───────────────────────────────────────────
function createElement(type, cx, cy) {
    const el = {
        id: uid(),
        type: type,
        x: snap(cx),
        y: snap(cy),
        text: type === 'actor' ? 'Actor' : type === 'usecase' ? 'Use Case' : 'System',
    };
    if (type === 'boundary') {
        el.w = CFG.BOUNDARY_W;
        el.h = CFG.BOUNDARY_H;
    }
    if (type === 'usecase') {
        el.spec = {
            description: '', actor: '', precondition: '',
            basicFlow: '', extension: '', postCondition: '',
            specialRequirement: ''
        };
    }
    S.elements.push(el);
    pushHistory();
    renderAll();
    updateCounts();

    // Entrance animation — each element type has its own choreography
    const svgEl = DOM.canvas.querySelector(`[data-id="${el.id}"]`);
    if (svgEl) {
        svgEl.classList.add('el-enter');
        const delay = el.type === 'actor' ? 850 : el.type === 'usecase' ? 550 : 500;
        setTimeout(() => svgEl.classList.remove('el-enter'), delay);
    }
    return el;
}

function getElementById(id) { return S.elements.find(e => e.id === id); }
function getConnectionById(id) { return S.connections.find(c => c.id === id); }

function isSpecComplete(el) {
    if (el.type !== 'usecase' || !el.spec) return false;
    if (!el.text || !el.text.trim()) return false;
    const s = el.spec;
    return s.description.trim() !== '' && s.actor.trim() !== '' &&
           s.precondition.trim() !== '' && s.basicFlow.trim() !== '' &&
           s.extension.trim() !== '' && s.postCondition.trim() !== '' &&
           s.specialRequirement.trim() !== '';
}

let _deleting = false;
function deleteSelected() {
    if (S.selected.size === 0 || _deleting) return;
    const ids = new Set(S.selected);

    // Collect all connection IDs that will die (selected + orphaned)
    const deadConns = new Set();
    S.connections.forEach(c => {
        if (ids.has(c.id) || ids.has(c.fromId) || ids.has(c.toId)) deadConns.add(c.id);
    });

    // Apply exit animation classes to every affected SVG node
    const allDead = new Set([...ids, ...deadConns]);
    allDead.forEach(id => {
        const node = DOM.canvas.querySelector(`[data-id="${id}"]`);
        if (!node) return;
        node.classList.add(node.classList.contains('connection') ? 'conn-exit' : 'el-exit');
    });

    _deleting = true;

    // Wait for the animation, then commit the state change
    setTimeout(() => {
        S.elements = S.elements.filter(e => !ids.has(e.id));
        S.connections = S.connections.filter(c => !deadConns.has(c.id));
        S.selected.clear();
        _deleting = false;
        pushHistory();
        renderAll();
        updatePanel();
        updateCounts();
        toast('Deleted', 'info');
    }, 280);
}

function duplicateElement(id) {
    const el = getElementById(id);
    if (!el) return;
    const dup = { ...deepClone(el), id: uid(), x: el.x + 30, y: el.y + 30 };
    S.elements.push(dup);
    S.selected.clear();
    S.selected.add(dup.id);
    pushHistory();
    renderAll();
    updatePanel();
    updateCounts();
}

function bringToFront(id) {
    const idx = S.elements.findIndex(e => e.id === id);
    if (idx < 0) return;
    const [el] = S.elements.splice(idx, 1);
    S.elements.push(el);
    pushHistory();
    renderAll();
}

function sendToBack(id) {
    const idx = S.elements.findIndex(e => e.id === id);
    if (idx < 0) return;
    const [el] = S.elements.splice(idx, 1);
    S.elements.unshift(el);
    pushHistory();
    renderAll();
}

// ─── CONNECTION CRUD ────────────────────────────────────────
function createConnection(type, fromId, toId) {
    // Avoid duplicates
    const exists = S.connections.find(c =>
        c.type === type && c.fromId === fromId && c.toId === toId
    );
    if (exists || fromId === toId) return null;
    const conn = { id: uid(), type, fromId, toId };
    S.connections.push(conn);
    pushHistory();
    renderAll();
    updateCounts();

    // Draw-in animation
    const svgEl = DOM.canvas.querySelector(`[data-id="${conn.id}"]`);
    if (svgEl) {
        svgEl.classList.add('conn-enter');
        svgEl.addEventListener('animationend', () => svgEl.classList.remove('conn-enter'), { once: true });
    }
    return conn;
}

// ─── GEOMETRY ───────────────────────────────────────────────

// Get center point of an element
function getCenter(el) {
    if (el.type === 'boundary') return { x: el.x + el.w / 2, y: el.y + el.h / 2 };
    return { x: el.x, y: el.y };
}

// Get bounding box of an element
function getBounds(el) {
    if (el.type === 'actor') {
        const hw = CFG.ACTOR_W / 2, hh = CFG.ACTOR_H / 2 + 12;
        return { x: el.x - hw, y: el.y - hh, w: CFG.ACTOR_W, h: CFG.ACTOR_H + 24 };
    }
    if (el.type === 'usecase') {
        return { x: el.x - CFG.USECASE_RX, y: el.y - CFG.USECASE_RY, w: CFG.USECASE_RX * 2, h: CFG.USECASE_RY * 2 };
    }
    if (el.type === 'boundary') {
        return { x: el.x, y: el.y, w: el.w, h: el.h };
    }
    return { x: el.x, y: el.y, w: 0, h: 0 };
}

// Ellipse boundary intersection: from center (cx,cy) toward target (tx,ty)
function ellipseIntersect(cx, cy, rx, ry, tx, ty) {
    const dx = tx - cx, dy = ty - cy;
    if (dx === 0 && dy === 0) return { x: cx + rx, y: cy };
    const angle = Math.atan2(dy, dx);
    return {
        x: cx + rx * Math.cos(angle),
        y: cy + ry * Math.sin(angle),
    };
}

// Rectangle boundary intersection: from center toward target
function rectIntersect(cx, cy, hw, hh, tx, ty) {
    const dx = tx - cx, dy = ty - cy;
    if (dx === 0 && dy === 0) return { x: cx + hw, y: cy };
    const absDx = Math.abs(dx), absDy = Math.abs(dy);
    // Determine which edge the line exits through
    if (absDx * hh > absDy * hw) {
        // Hits vertical edge
        const sx = Math.sign(dx);
        return { x: cx + sx * hw, y: cy + dy * (hw / absDx) };
    } else {
        // Hits horizontal edge
        const sy = Math.sign(dy);
        return { x: cx + dx * (hh / absDy), y: cy + sy * hh };
    }
}

// Get the boundary point of an element toward a target point.
// The boundary is the shape edges where connections should terminate —
// for actors this is the stick figure body, NOT the text label box.
function getBoundaryPoint(el, tx, ty) {
    const c = getCenter(el);
    if (el.type === 'usecase') {
        return ellipseIntersect(c.x, c.y, CFG.USECASE_RX + 2, CFG.USECASE_RY + 2, tx, ty);
    }
    if (el.type === 'actor') {
        // Tight ellipse around the stick figure body only (head top=-33, feet=30)
        // Center is at actor origin (0,0), body midpoint ≈ -1.5
        return ellipseIntersect(c.x, c.y - 1, 20, 34, tx, ty);
    }
    if (el.type === 'boundary') {
        return rectIntersect(c.x, c.y, el.w / 2 + 2, el.h / 2 + 2, tx, ty);
    }
    return c;
}

// ─── SMART CONNECTION ROUTING ────────────────────────────────
// Computes curved paths so parallel/overlapping connections stay readable.
// Sibling connections (same endpoint pair) are spread apart with perpendicular
// offsets; connections that fan out from one node get slight curvature so they
// don't pile on top of each other.

function getConnectionCurve(conn) {
    const fromEl = getElementById(conn.fromId);
    const toEl = getElementById(conn.toId);
    if (!fromEl || !toEl) return null;
    const fc = getCenter(fromEl);
    const tc = getCenter(toEl);

    // If the connection has a manual bend point, use it directly
    if (conn.bendX !== undefined && conn.bendY !== undefined) {
        const mx = conn.bendX;
        const my = conn.bendY;
        const hasCurve = true;

        const p1 = getBoundaryPoint(fromEl, mx, my);
        const p2 = getBoundaryPoint(toEl, mx, my);

        return {
            x1: p1.x, y1: p1.y,
            x2: p2.x, y2: p2.y,
            cx: mx,   cy: my,
            hasCurve,
        };
    }

    // Find sibling connections (same pair, either direction)
    const siblings = S.connections.filter(c =>
        (c.fromId === conn.fromId && c.toId === conn.toId) ||
        (c.fromId === conn.toId && c.toId === conn.fromId)
    );
    const idx = siblings.indexOf(conn);
    const total = siblings.length;

    // Direction vector and perpendicular
    const dx = tc.x - fc.x;
    const dy = tc.y - fc.y;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const px = -dy / len;  // perpendicular x
    const py =  dx / len;  // perpendicular y

    // Spread siblings apart
    const SPREAD = 40;
    const offset = total > 1 ? (idx - (total - 1) / 2) * SPREAD : 0;

    // Connections sharing one endpoint with many others get a slight curve
    // so fan-out lines don't stack
    let fanCurve = 0;
    if (total === 1) {
        const fanFrom = S.connections.filter(c => c.fromId === conn.fromId || c.toId === conn.fromId);
        const fanTo   = S.connections.filter(c => c.fromId === conn.toId   || c.toId === conn.toId);
        if (fanFrom.length > 2 || fanTo.length > 2) {
            // Apply a tiny distinguishing curve based on conn index in global list
            const globalIdx = S.connections.indexOf(conn);
            fanCurve = ((globalIdx % 3) - 1) * 12;  // -12, 0, or +12
        }
    }

    const totalOffset = offset + fanCurve;

    // Control point at midpoint + perpendicular offset
    const mx = (fc.x + tc.x) / 2 + px * totalOffset;
    const my = (fc.y + tc.y) / 2 + py * totalOffset;

    const hasCurve = Math.abs(totalOffset) > 2;

    // Boundary exit points: aim toward control point when curved, toward
    // the other element's center when straight — keeps entry angles natural
    const aimFromX = hasCurve ? mx : tc.x;
    const aimFromY = hasCurve ? my : tc.y;
    const aimToX   = hasCurve ? mx : fc.x;
    const aimToY   = hasCurve ? my : fc.y;

    const p1 = getBoundaryPoint(fromEl, aimFromX, aimFromY);
    const p2 = getBoundaryPoint(toEl,   aimToX,   aimToY);

    return {
        x1: p1.x, y1: p1.y,
        x2: p2.x, y2: p2.y,
        cx: mx,   cy: my,
        hasCurve,
    };
}

// Build SVG path string from a curve object
function curveToPath(c) {
    return c.hasCurve
        ? `M ${c.x1} ${c.y1} Q ${c.cx} ${c.cy} ${c.x2} ${c.y2}`
        : `M ${c.x1} ${c.y1} L ${c.x2} ${c.y2}`;
}

// Pull the endpoint back along the approach direction by `amount` pixels.
// Used so arrowhead tips sit at the boundary without the line going through them.
function shortenCurveEnd(c, amount) {
    const fromX = c.hasCurve ? c.cx : c.x1;
    const fromY = c.hasCurve ? c.cy : c.y1;
    const dx = c.x2 - fromX;
    const dy = c.y2 - fromY;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    return { ...c, x2: c.x2 - (dx / len) * amount, y2: c.y2 - (dy / len) * amount };
}

// Midpoint of a quadratic bezier at t = 0.5
function curveMidpoint(c) {
    if (!c.hasCurve) return { x: (c.x1 + c.x2) / 2, y: (c.y1 + c.y2) / 2 };
    return {
        x: 0.25 * c.x1 + 0.5 * c.cx + 0.25 * c.x2,
        y: 0.25 * c.y1 + 0.5 * c.cy + 0.25 * c.y2,
    };
}

// Arrowhead polygon — direction comes from curve tangent at the endpoint.
// Produces a slim triangle: tip at (x,y), base corners spread at ±25° behind.
function arrowPoints(x, y, fromX, fromY, size) {
    const angle = Math.atan2(y - fromY, x - fromX);
    const halfSpread = Math.PI * 0.85;     // ~153° → slim 27° half-angle
    return [
        x, y,
        x + size * Math.cos(angle + halfSpread), y + size * Math.sin(angle + halfSpread),
        x + size * Math.cos(angle - halfSpread), y + size * Math.sin(angle - halfSpread),
    ].join(',');
}

// Legacy wrapper kept for any callers that still use the old name
function getConnectionPoints(conn) {
    const c = getConnectionCurve(conn);
    return c ? { x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2 } : null;
}

// Point-in-element hit test
function hitTest(px, py) {
    // Iterate in reverse (top elements first)
    for (let i = S.elements.length - 1; i >= 0; i--) {
        const el = S.elements[i];
        const b = getBounds(el);
        if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) {
            if (el.type === 'usecase') {
                // Tighter hit test for ellipse
                const c = getCenter(el);
                const dx = (px - c.x) / CFG.USECASE_RX;
                const dy = (py - c.y) / CFG.USECASE_RY;
                if (dx * dx + dy * dy <= 1.1) return el;
            } else {
                return el;
            }
        }
    }
    return null;
}

// Hit test for connections — samples along bezier for curved paths
function hitTestConnection(px, py) {
    const threshold = 8 / S.zoom;
    for (let i = S.connections.length - 1; i >= 0; i--) {
        const conn = S.connections[i];
        const c = getConnectionCurve(conn);
        if (!c) continue;

        if (!c.hasCurve) {
            // Straight line — fast segment test
            if (distToSegment(px, py, c.x1, c.y1, c.x2, c.y2) < threshold) return conn;
        } else {
            // Sample 20 points along the quadratic bezier
            let minD = Infinity;
            for (let t = 0; t <= 1; t += 0.05) {
                const bx = (1 - t) * (1 - t) * c.x1 + 2 * (1 - t) * t * c.cx + t * t * c.x2;
                const by = (1 - t) * (1 - t) * c.y1 + 2 * (1 - t) * t * c.cy + t * t * c.y2;
                const d = distance(px, py, bx, by);
                if (d < minD) minD = d;
            }
            if (minD < threshold) return conn;
        }
    }
    return null;
}

function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return distance(px, py, x1, y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = clamp(t, 0, 1);
    return distance(px, py, x1 + t * dx, y1 + t * dy);
}

// Check if a point is inside a resize handle area of a boundary
function hitTestResizeHandle(el, px, py) {
    if (el.type !== 'boundary' || !S.selected.has(el.id)) return null;
    const hs = CFG.HANDLE_SIZE / S.zoom;
    const handles = getResizeHandles(el);
    for (const h of handles) {
        if (Math.abs(px - h.x) <= hs && Math.abs(py - h.y) <= hs) return h;
    }
    return null;
}

function getResizeHandles(el) {
    const { x, y, w, h } = el;
    return [
        { x: x, y: y, cursor: 'nw' },
        { x: x + w / 2, y: y, cursor: 'n' },
        { x: x + w, y: y, cursor: 'ne' },
        { x: x + w, y: y + h / 2, cursor: 'e' },
        { x: x + w, y: y + h, cursor: 'se' },
        { x: x + w / 2, y: y + h, cursor: 's' },
        { x: x, y: y + h, cursor: 'sw' },
        { x: x, y: y + h / 2, cursor: 'w' },
    ];
}

// Hit test for connection bend handle — returns conn if near its midpoint handle
function hitTestBendHandle(px, py) {
    const threshold = 10 / S.zoom;
    for (const connId of S.selected) {
        const conn = getConnectionById(connId);
        if (!conn) continue;
        const curve = getConnectionCurve(conn);
        if (!curve) continue;
        const mid = curveMidpoint(curve);
        if (Math.abs(px - mid.x) <= threshold && Math.abs(py - mid.y) <= threshold) {
            return conn;
        }
    }
    return null;
}

// ─── SVG RENDERING ──────────────────────────────────────────

function renderAll() {
    renderBoundaries();
    renderElements();
    renderConnections();
    updateEmptyState();
    updateGridColors();
    updateSpecBadge();
}

function updateSpecBadge() {
    const dot = $('#spec-badge-dot');
    if (!dot) return;
    const usecases = S.elements.filter(el => el.type === 'usecase');
    const hasIncomplete = usecases.length > 0 && usecases.some(el => !isSpecComplete(el));
    dot.classList.toggle('show', hasIncomplete);
}

function updateGridColors() {
    // Update grid pattern stroke colors via style
    const smallPaths = document.querySelectorAll('#grid-small path');
    const largePaths = document.querySelectorAll('#grid-large path');
    smallPaths.forEach(p => { p.style.stroke = getComputedStyle(document.documentElement).getPropertyValue('--grid-color'); });
    largePaths.forEach(p => { p.style.stroke = getComputedStyle(document.documentElement).getPropertyValue('--grid-color-major'); });
}

function updateEmptyState() {
    if (DOM.canvasEmpty) {
        DOM.canvasEmpty.classList.toggle('hidden', S.elements.length > 0);
    }
}

function updateCounts() {
    if (DOM.elCount) DOM.elCount.textContent = S.elements.length + ' element' + (S.elements.length !== 1 ? 's' : '');
    if (DOM.connCount) DOM.connCount.textContent = S.connections.length + ' connection' + (S.connections.length !== 1 ? 's' : '');
}

// Render all system boundaries (behind everything else)
function renderBoundaries() {
    const layer = DOM.boundariesLayer;
    layer.innerHTML = '';
    S.elements.filter(e => e.type === 'boundary').forEach(el => {
        layer.appendChild(createBoundarySVG(el));
    });
}

// Render all non-boundary elements
function renderElements() {
    const layer = DOM.elementsLayer;
    layer.innerHTML = '';
    S.elements.filter(e => e.type !== 'boundary').forEach(el => {
        if (el.type === 'actor') layer.appendChild(createActorSVG(el));
        else if (el.type === 'usecase') layer.appendChild(createUseCaseSVG(el));
    });
}

// Render all connections
function renderConnections() {
    const layer = DOM.connectionsLayer;
    layer.innerHTML = '';
    S.connections.forEach(conn => {
        const g = createConnectionSVG(conn);
        if (g) layer.appendChild(g);
    });
}

// --- Actor SVG ---
function createActorSVG(el) {
    const g = svgNS('g');
    g.setAttribute('class', 'el-actor' + (S.selected.has(el.id) ? ' selected' : ''));
    g.setAttribute('data-id', el.id);
    g.setAttribute('transform', `translate(${el.x}, ${el.y})`);

    // Transparent hit area
    const hit = svgNS('rect');
    hit.setAttribute('class', 'hit-area');
    hit.setAttribute('x', -CFG.ACTOR_W / 2);
    hit.setAttribute('y', -(CFG.ACTOR_H / 2 + 4));
    hit.setAttribute('width', CFG.ACTOR_W);
    hit.setAttribute('height', CFG.ACTOR_H + 24);
    g.appendChild(hit);

    // Head
    const head = svgNS('circle');
    head.setAttribute('class', 'actor-head');
    head.setAttribute('cx', 0);
    head.setAttribute('cy', -22);
    head.setAttribute('r', CFG.ACTOR_HEAD_R);
    g.appendChild(head);

    // Body — separate lines so each limb can animate its own stroke-draw
    const parts = [
        ['actor-body actor-torso',  0, -11,   0,  12],
        ['actor-body actor-arms', -16,  -2,  16,  -2],
        ['actor-body actor-lleg',   0,  12, -12,  30],
        ['actor-body actor-rleg',   0,  12,  12,  30],
    ];
    parts.forEach(([cls, x1, y1, x2, y2]) => {
        const ln = svgNS('line');
        ln.setAttribute('class', cls);
        ln.setAttribute('x1', x1); ln.setAttribute('y1', y1);
        ln.setAttribute('x2', x2); ln.setAttribute('y2', y2);
        g.appendChild(ln);
    });

    // Selection box
    const sel = svgNS('rect');
    sel.setAttribute('class', 'element-selection-box');
    sel.setAttribute('x', -CFG.ACTOR_W / 2 - 2);
    sel.setAttribute('y', -(CFG.ACTOR_H / 2 + 6));
    sel.setAttribute('width', CFG.ACTOR_W + 4);
    sel.setAttribute('height', CFG.ACTOR_H + 28);
    sel.setAttribute('rx', 4);
    g.appendChild(sel);

    // Label
    const text = svgNS('text');
    text.setAttribute('y', 46);
    text.textContent = el.text;
    g.appendChild(text);

    return g;
}

// --- Use Case SVG ---
function createUseCaseSVG(el) {
    const g = svgNS('g');
    g.setAttribute('class', 'el-usecase' + (S.selected.has(el.id) ? ' selected' : ''));
    g.setAttribute('data-id', el.id);
    g.setAttribute('transform', `translate(${el.x}, ${el.y})`);

    const ellipse = svgNS('ellipse');
    ellipse.setAttribute('cx', 0);
    ellipse.setAttribute('cy', 0);
    ellipse.setAttribute('rx', CFG.USECASE_RX);
    ellipse.setAttribute('ry', CFG.USECASE_RY);
    g.appendChild(ellipse);

    // Selection box
    const sel = svgNS('rect');
    sel.setAttribute('class', 'element-selection-box');
    sel.setAttribute('x', -(CFG.USECASE_RX + 4));
    sel.setAttribute('y', -(CFG.USECASE_RY + 4));
    sel.setAttribute('width', (CFG.USECASE_RX + 4) * 2);
    sel.setAttribute('height', (CFG.USECASE_RY + 4) * 2);
    sel.setAttribute('rx', CFG.USECASE_RY);
    g.appendChild(sel);

    // Wrap long text
    const words = el.text.split(' ');
    if (words.length <= 3 && el.text.length <= 18) {
        const text = svgNS('text');
        text.setAttribute('y', 1);
        text.textContent = el.text;
        g.appendChild(text);
    } else {
        // Split into two lines
        const mid = Math.ceil(words.length / 2);
        const line1 = words.slice(0, mid).join(' ');
        const line2 = words.slice(mid).join(' ');
        const text = svgNS('text');
        const ts1 = svgNS('tspan');
        ts1.setAttribute('x', 0);
        ts1.setAttribute('dy', '-0.4em');
        ts1.textContent = line1;
        const ts2 = svgNS('tspan');
        ts2.setAttribute('x', 0);
        ts2.setAttribute('dy', '1.2em');
        ts2.textContent = line2;
        text.appendChild(ts1);
        text.appendChild(ts2);
        g.appendChild(text);
    }

    // Spec completeness badge
    if (el.spec) {
        const complete = isSpecComplete(el);
        const badge = svgNS('g');
        badge.setAttribute('class', 'spec-badge');
        const bx = CFG.USECASE_RX - 8;
        const by = -(CFG.USECASE_RY - 8);

        const circle = svgNS('circle');
        circle.setAttribute('cx', bx);
        circle.setAttribute('cy', by);
        circle.setAttribute('r', 8);
        circle.setAttribute('fill', complete ? '#22c55e' : '#f59e0b');
        circle.setAttribute('stroke', 'white');
        circle.setAttribute('stroke-width', '1.5');
        badge.appendChild(circle);

        if (complete) {
            const check = svgNS('polyline');
            check.setAttribute('points', `${bx-4},${by} ${bx-1},${by+3} ${bx+4},${by-3}`);
            check.setAttribute('fill', 'none');
            check.setAttribute('stroke', 'white');
            check.setAttribute('stroke-width', '2');
            check.setAttribute('stroke-linecap', 'round');
            check.setAttribute('stroke-linejoin', 'round');
            badge.appendChild(check);
        } else {
            const excLine = svgNS('line');
            excLine.setAttribute('x1', bx); excLine.setAttribute('y1', by - 3);
            excLine.setAttribute('x2', bx); excLine.setAttribute('y2', by + 1);
            excLine.setAttribute('stroke', 'white');
            excLine.setAttribute('stroke-width', '2');
            excLine.setAttribute('stroke-linecap', 'round');
            badge.appendChild(excLine);
            const excDot = svgNS('circle');
            excDot.setAttribute('cx', bx);
            excDot.setAttribute('cy', by + 4);
            excDot.setAttribute('r', 1);
            excDot.setAttribute('fill', 'white');
            badge.appendChild(excDot);
        }
        g.appendChild(badge);
    }

    return g;
}

// --- System Boundary SVG ---
function createBoundarySVG(el) {
    const g = svgNS('g');
    g.setAttribute('class', 'el-boundary' + (S.selected.has(el.id) ? ' selected' : ''));
    g.setAttribute('data-id', el.id);
    g.setAttribute('transform', `translate(${el.x}, ${el.y})`);

    const rect = svgNS('rect');
    rect.setAttribute('x', 0);
    rect.setAttribute('y', 0);
    rect.setAttribute('width', el.w);
    rect.setAttribute('height', el.h);
    g.appendChild(rect);

    // Title
    const text = svgNS('text');
    text.setAttribute('class', 'boundary-title');
    text.setAttribute('x', el.w / 2);
    text.setAttribute('y', 24);
    text.setAttribute('text-anchor', 'middle');
    text.textContent = el.text;
    g.appendChild(text);

    // Resize handles (only visible when selected)
    if (S.selected.has(el.id)) {
        getResizeHandles(el).forEach(h => {
            const handle = svgNS('rect');
            handle.setAttribute('class', 'resize-handle ' + h.cursor);
            handle.setAttribute('x', h.x - el.x - CFG.HANDLE_SIZE / 2);
            handle.setAttribute('y', h.y - el.y - CFG.HANDLE_SIZE / 2);
            handle.setAttribute('width', CFG.HANDLE_SIZE);
            handle.setAttribute('height', CFG.HANDLE_SIZE);
            handle.setAttribute('rx', 2);
            handle.setAttribute('data-cursor', h.cursor);
            g.appendChild(handle);
        });
    }

    return g;
}

// --- Connection SVG (path-based with smart curves) ---
function createConnectionSVG(conn) {
    const curve = getConnectionCurve(conn);
    if (!curve) return null;

    const hasArrow = conn.type === 'include' || conn.type === 'extend' || conn.type === 'inherit';

    // For arrowed connections, shorten the visible path so the arrowhead
    // tip sits cleanly at the element boundary without overlapping.
    const drawCurve = hasArrow ? shortenCurveEnd(curve, CFG.ARROW_SIZE * 0.7) : curve;
    const pathD = curveToPath(drawCurve);

    const g = svgNS('g');
    g.setAttribute('class', 'connection type-' + conn.type + (S.selected.has(conn.id) ? ' selected' : ''));
    g.setAttribute('data-id', conn.id);

    // Invisible fat hit area (full length for easy clicking)
    const hitPath = svgNS('path');
    hitPath.setAttribute('class', 'conn-hit');
    hitPath.setAttribute('d', curveToPath(curve));
    g.appendChild(hitPath);

    // Visible path (shortened for arrowed connections)
    const visPath = svgNS('path');
    visPath.setAttribute('class', 'conn-line');
    visPath.setAttribute('d', pathD);
    g.appendChild(visPath);

    // Flowing directional pulse — small dots travel source → target
    const flowPath = svgNS('path');
    flowPath.setAttribute('class', 'conn-flow');
    flowPath.setAttribute('d', curveToPath(curve));
    g.appendChild(flowPath);

    // Arrowhead for include/extend — points at the original boundary, direction
    // taken from the tangent at the end of the curve
    if (hasArrow) {
        const arrowFromX = curve.hasCurve ? curve.cx : curve.x1;
        const arrowFromY = curve.hasCurve ? curve.cy : curve.y1;
        const arrow = svgNS('polygon');
        arrow.setAttribute('class', 'conn-arrow');
        arrow.setAttribute('points', arrowPoints(curve.x2, curve.y2, arrowFromX, arrowFromY, CFG.ARROW_SIZE));
        g.appendChild(arrow);
    }

    // Label for include/extend — positioned at curve midpoint
    if (conn.type === 'include' || conn.type === 'extend') {
        const mid = curveMidpoint(curve);
        const labelText = conn.type === 'include' ? '\u00ABinclude\u00BB' : '\u00ABextend\u00BB';

        // Pill-shaped background for readability
        const bg = svgNS('rect');
        bg.setAttribute('class', 'conn-label-bg');
        const tw = labelText.length * 6.5 + 14;
        bg.setAttribute('x', mid.x - tw / 2);
        bg.setAttribute('y', mid.y - 10);
        bg.setAttribute('width', tw);
        bg.setAttribute('height', 20);
        bg.setAttribute('rx', 10);
        g.appendChild(bg);

        const text = svgNS('text');
        text.setAttribute('class', 'conn-label');
        text.setAttribute('x', mid.x);
        text.setAttribute('y', mid.y + 4);
        text.textContent = labelText;
        g.appendChild(text);
    }

    // Bend handle — draggable control point shown when connection is selected
    if (S.selected.has(conn.id)) {
        const mid = curveMidpoint(curve);
        const hs = 6;
        const handle = svgNS('rect');
        handle.setAttribute('class', 'conn-bend-handle');
        handle.setAttribute('x', mid.x - hs);
        handle.setAttribute('y', mid.y - hs);
        handle.setAttribute('width', hs * 2);
        handle.setAttribute('height', hs * 2);
        handle.setAttribute('rx', 2);
        handle.setAttribute('transform', `rotate(45 ${mid.x} ${mid.y})`);
        handle.setAttribute('data-bend', conn.id);
        g.appendChild(handle);
    }

    return g;
}

// ─── CANVAS TRANSFORM ───────────────────────────────────────
function updateTransform() {
    DOM.transform.setAttribute('transform', `translate(${S.panX}, ${S.panY}) scale(${S.zoom})`);

    // Move rubber-band selection rect and connection preview into screen space
    // (they're children of the root SVG, not the transform group)
}

// Instant zoom — used by mouse-wheel for zero-lag response
function setZoom(newZoom, cx, cy) {
    const oldZoom = S.zoom;
    newZoom = clamp(newZoom, CFG.MIN_ZOOM, CFG.MAX_ZOOM);
    if (newZoom === oldZoom) return;

    const r = DOM.canvas.getBoundingClientRect();
    if (cx === undefined) cx = r.width / 2;
    if (cy === undefined) cy = r.height / 2;

    S.panX = cx - (cx - S.panX) * (newZoom / oldZoom);
    S.panY = cy - (cy - S.panY) * (newZoom / oldZoom);
    S.zoom = newZoom;
    updateTransform();
    DOM.zoomLabel.textContent = Math.round(S.zoom * 100) + '%';
}

// ─── SMOOTH ANIMATED ZOOM ───────────────────────────────────
// Buttons and fit-to-view use this for a polished, interpolated transition.
let _zoomAnim = null;

function animatePanZoom(targetZoom, targetPanX, targetPanY, duration) {
    if (_zoomAnim) { cancelAnimationFrame(_zoomAnim); _zoomAnim = null; }
    duration = duration || 300;
    const sz = S.zoom, spx = S.panX, spy = S.panY;
    const t0 = performance.now();

    function tick(now) {
        const p = Math.min((now - t0) / duration, 1);
        const e = 1 - Math.pow(1 - p, 3);          // ease-out cubic
        S.zoom = sz  + (targetZoom - sz)  * e;
        S.panX = spx + (targetPanX - spx) * e;
        S.panY = spy + (targetPanY - spy) * e;
        updateTransform();
        DOM.zoomLabel.textContent = Math.round(S.zoom * 100) + '%';
        if (p < 1) _zoomAnim = requestAnimationFrame(tick);
        else _zoomAnim = null;
    }
    _zoomAnim = requestAnimationFrame(tick);
}

// Smooth zoom toward screen-center (used by +/- buttons)
function animateZoomTo(targetZoom) {
    targetZoom = clamp(targetZoom, CFG.MIN_ZOOM, CFG.MAX_ZOOM);
    const r = DOM.canvas.getBoundingClientRect();
    const cx = r.width / 2, cy = r.height / 2;
    const tpx = cx - (cx - S.panX) * (targetZoom / S.zoom);
    const tpy = cy - (cy - S.panY) * (targetZoom / S.zoom);
    animatePanZoom(targetZoom, tpx, tpy, 220);
}

function zoomIn()  { animateZoomTo(S.zoom * 1.25); }
function zoomOut() { animateZoomTo(S.zoom / 1.25); }

function fitToView() {
    if (S.elements.length === 0) {
        animatePanZoom(1, 0, 0, 350);
        return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    S.elements.forEach(el => {
        const b = getBounds(el);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
    });
    const pad = 60;
    const r = DOM.canvas.getBoundingClientRect();
    const contentW = maxX - minX + pad * 2;
    const contentH = maxY - minY + pad * 2;
    const zoom = clamp(Math.min(r.width / contentW, r.height / contentH), CFG.MIN_ZOOM, CFG.MAX_ZOOM);
    const panX = (r.width - (maxX + minX) * zoom) / 2;
    const panY = (r.height - (maxY + minY) * zoom) / 2;
    animatePanZoom(zoom, panX, panY, 400);
}

function resetZoom() {
    animatePanZoom(1, 0, 0, 300);
}

// ─── SELECTION ──────────────────────────────────────────────
function selectElement(id, additive) {
    if (!additive) S.selected.clear();
    S.selected.add(id);
    renderAll();
    updatePanel();
}

function deselectAll() {
    if (S.selected.size === 0) return;
    S.selected.clear();
    renderAll();
    updatePanel();
}

function selectAll() {
    S.elements.forEach(e => S.selected.add(e.id));
    renderAll();
    updatePanel();
}

// Rubber band selection
function updateRubberBand(sx, sy) {
    const rx = Math.min(S.rbStartX, sx);
    const ry = Math.min(S.rbStartY, sy);
    const rw = Math.abs(sx - S.rbStartX);
    const rh = Math.abs(sy - S.rbStartY);
    DOM.selectionRect.setAttribute('x', rx);
    DOM.selectionRect.setAttribute('y', ry);
    DOM.selectionRect.setAttribute('width', rw);
    DOM.selectionRect.setAttribute('height', rh);
}

function finishRubberBand(sx, sy) {
    DOM.selectionRect.style.display = 'none';

    // Convert screen rect to canvas rect
    const r = DOM.canvas.getBoundingClientRect();
    const rx = Math.min(S.rbStartX, sx);
    const ry = Math.min(S.rbStartY, sy);
    const rw = Math.abs(sx - S.rbStartX);
    const rh = Math.abs(sy - S.rbStartY);

    // Convert to canvas space
    const cx = (rx - r.left - S.panX) / S.zoom;
    const cy = (ry - r.top - S.panY) / S.zoom;
    const cw = rw / S.zoom;
    const ch = rh / S.zoom;

    // Select elements within the rubber band
    S.selected.clear();
    S.elements.forEach(el => {
        const b = getBounds(el);
        const elCx = b.x + b.w / 2;
        const elCy = b.y + b.h / 2;
        if (elCx >= cx && elCx <= cx + cw && elCy >= cy && elCy <= cy + ch) {
            S.selected.add(el.id);
        }
    });
    renderAll();
    updatePanel();
}

// ─── DRAG & MOVE ────────────────────────────────────────────
function startDrag(el, cx, cy) {
    S.dragging = true;
    S.dragStartX = cx;
    S.dragStartY = cy;
    S.dragOffsets.clear();

    S.selected.forEach(id => {
        const e = getElementById(id);
        if (e) S.dragOffsets.set(id, { dx: e.x - cx, dy: e.y - cy });
    });
}

function onDrag(cx, cy) {
    S.dragOffsets.forEach((off, id) => {
        const el = getElementById(id);
        if (!el) return;
        el.x = snap(cx + off.dx);
        el.y = snap(cy + off.dy);
    });
    // Update DOM transforms directly for performance (no full re-render)
    updateElementPositions();
    renderConnections(); // connections must update as elements move
}

function endDrag() {
    if (S.dragging) {
        S.dragging = false;
        S.dragOffsets.clear();
        pushHistory();
        renderAll();
    }
}

// Update only the transform of moved elements (fast path)
function updateElementPositions() {
    S.selected.forEach(id => {
        const el = getElementById(id);
        if (!el) return;
        const svgEl = DOM.canvas.querySelector(`[data-id="${id}"]`);
        if (svgEl) {
            if (el.type === 'boundary') {
                svgEl.setAttribute('transform', `translate(${el.x}, ${el.y})`);
            } else {
                svgEl.setAttribute('transform', `translate(${el.x}, ${el.y})`);
            }
        }
    });
}

// ─── RESIZE (boundaries) ───────────────────────────────────
function startResize(el, handle, cx, cy) {
    S.resizing = true;
    S.resizeHandle = handle;
    S.resizeElement = el.id;
    S.resizeStart = { x: el.x, y: el.y, w: el.w, h: el.h, cx, cy };
}

function onResize(cx, cy) {
    const el = getElementById(S.resizeElement);
    if (!el) return;
    const st = S.resizeStart;
    const dx = cx - st.cx;
    const dy = cy - st.cy;
    const dir = S.resizeHandle.cursor;

    let nx = st.x, ny = st.y, nw = st.w, nh = st.h;

    if (dir.includes('e')) nw = Math.max(CFG.BOUNDARY_MIN_W, snap(st.w + dx));
    if (dir.includes('w')) {
        const newW = Math.max(CFG.BOUNDARY_MIN_W, snap(st.w - dx));
        nx = snap(st.x + st.w - newW);
        nw = newW;
    }
    if (dir.includes('s')) nh = Math.max(CFG.BOUNDARY_MIN_H, snap(st.h + dy));
    if (dir.includes('n')) {
        const newH = Math.max(CFG.BOUNDARY_MIN_H, snap(st.h - dy));
        ny = snap(st.y + st.h - newH);
        nh = newH;
    }

    el.x = nx; el.y = ny; el.w = nw; el.h = nh;
    renderAll();
}

function endResize() {
    if (S.resizing) {
        S.resizing = false;
        S.resizeHandle = null;
        S.resizeElement = null;
        S.resizeStart = null;
        pushHistory();
        renderAll();
    }
}

// ─── INLINE EDITING ─────────────────────────────────────────
function showInlineEditor(el) {
    S.editing = true;
    S.editTarget = el.id;

    const editor = DOM.inlineEditor;
    const c = getCenter(el);
    const screen = canvasToScreen(c.x, c.y);

    editor.value = el.text;
    editor.style.left = (screen.x - 70) + 'px';
    editor.style.top = (screen.y - 14) + 'px';
    editor.style.width = '140px';
    editor.style.fontSize = (13 * S.zoom) + 'px';
    editor.classList.add('active');
    editor.focus();
    editor.select();

    // Adjust position for boundary titles
    if (el.type === 'boundary') {
        const s2 = canvasToScreen(el.x + el.w / 2, el.y + 24);
        editor.style.left = (s2.x - 70) + 'px';
        editor.style.top = (s2.y - 10) + 'px';
    }
}

function hideInlineEditor(save) {
    const editor = DOM.inlineEditor;
    if (!editor.classList.contains('active')) return;

    if (save && S.editTarget) {
        const el = getElementById(S.editTarget);
        if (el) {
            const newText = editor.value.trim();
            if (newText && newText !== el.text) {
                el.text = newText;
                pushHistory();
                renderAll();
            }
        }
    }

    editor.classList.remove('active');
    S.editing = false;
    S.editTarget = null;
}

// ─── PROPERTIES PANEL ───────────────────────────────────────
function updatePanel() {
    const content = DOM.panelContent;
    if (S.selected.size === 0) {
        DOM.panelTitle.textContent = 'Properties';
        content.innerHTML = `
            <div class="panel-empty">
                <i class="fas fa-mouse-pointer"></i>
                <p>Select an element to<br>edit its properties</p>
            </div>`;
        return;
    }

    if (S.selected.size > 1) {
        DOM.panelTitle.textContent = 'Multiple Selected';
        content.innerHTML = `
            <div class="panel-empty">
                <i class="fas fa-layer-group"></i>
                <p>${S.selected.size} items selected</p>
            </div>
            <button class="prop-delete" id="prop-delete-btn">
                <i class="fas fa-trash"></i> Delete All Selected
            </button>`;
        $('#prop-delete-btn')?.addEventListener('click', deleteSelected);
        return;
    }

    const id = [...S.selected][0];
    const el = getElementById(id);
    const conn = getConnectionById(id);

    if (el) {
        DOM.panelTitle.textContent = el.type.charAt(0).toUpperCase() + el.type.slice(1);
        let typeIcon = el.type === 'actor' ? 'fa-user' : el.type === 'usecase' ? 'fa-circle' : 'fa-square';
        let html = `
            <div class="prop-type"><i class="fas ${typeIcon}"></i> ${el.type}</div>
            <div class="prop-group">
                <label>Name</label>
                <input class="prop-input" id="prop-name" type="text" value="${escapeHtml(el.text)}">
            </div>
            <div class="prop-row">
                <div class="prop-group">
                    <label>X</label>
                    <input class="prop-input" id="prop-x" type="number" value="${Math.round(el.x)}">
                </div>
                <div class="prop-group">
                    <label>Y</label>
                    <input class="prop-input" id="prop-y" type="number" value="${Math.round(el.y)}">
                </div>
            </div>`;
        if (el.type === 'boundary') {
            html += `
            <div class="prop-row">
                <div class="prop-group">
                    <label>Width</label>
                    <input class="prop-input" id="prop-w" type="number" value="${Math.round(el.w)}" min="${CFG.BOUNDARY_MIN_W}">
                </div>
                <div class="prop-group">
                    <label>Height</label>
                    <input class="prop-input" id="prop-h" type="number" value="${Math.round(el.h)}" min="${CFG.BOUNDARY_MIN_H}">
                </div>
            </div>`;
        }
        if (el.type === 'usecase') {
            const complete = isSpecComplete(el);
            html += `
            <div class="prop-group" style="margin-top:8px;padding-top:12px;border-top:1px solid var(--border)">
                <label>Specification</label>
                <div class="spec-status ${complete ? 'complete' : 'incomplete'}">
                    <i class="fas ${complete ? 'fa-check-circle' : 'fa-exclamation-triangle'}"></i>
                    ${complete ? 'Complete' : 'Incomplete'}
                </div>
                <button class="spec-edit-btn" id="prop-spec-btn">
                    <i class="fas fa-edit"></i> Edit Specification
                </button>
            </div>`;
        }
        html += `<button class="prop-delete" id="prop-delete-btn"><i class="fas fa-trash"></i> Delete</button>`;
        content.innerHTML = html;

        // Bind inputs
        const nameInput = $('#prop-name');
        const xInput = $('#prop-x');
        const yInput = $('#prop-y');
        nameInput?.addEventListener('change', () => {
            const v = nameInput.value.trim();
            if (v) { el.text = v; pushHistory(); renderAll(); }
        });
        xInput?.addEventListener('change', () => {
            el.x = parseFloat(xInput.value) || 0; pushHistory(); renderAll();
        });
        yInput?.addEventListener('change', () => {
            el.y = parseFloat(yInput.value) || 0; pushHistory(); renderAll();
        });
        if (el.type === 'boundary') {
            const wInput = $('#prop-w');
            const hInput = $('#prop-h');
            wInput?.addEventListener('change', () => {
                el.w = Math.max(CFG.BOUNDARY_MIN_W, parseFloat(wInput.value) || CFG.BOUNDARY_W); pushHistory(); renderAll();
            });
            hInput?.addEventListener('change', () => {
                el.h = Math.max(CFG.BOUNDARY_MIN_H, parseFloat(hInput.value) || CFG.BOUNDARY_H); pushHistory(); renderAll();
            });
        }
        $('#prop-spec-btn')?.addEventListener('click', () => openSpecEditor(el.id));
        $('#prop-delete-btn')?.addEventListener('click', deleteSelected);

    } else if (conn) {
        DOM.panelTitle.textContent = 'Connection';
        const fromEl = getElementById(conn.fromId);
        const toEl = getElementById(conn.toId);
        const typeLabel = conn.type === 'association' ? 'Association' : conn.type === 'include' ? '\u00ABinclude\u00BB' : conn.type === 'extend' ? '\u00ABextend\u00BB' : 'Inherit';
        const hasBend = conn.bendX !== undefined;
        content.innerHTML = `
            <div class="prop-type"><i class="fas fa-minus"></i> ${typeLabel}</div>
            <div class="prop-group">
                <label>From</label>
                <input class="prop-input" type="text" value="${escapeHtml(fromEl?.text || '?')}" readonly style="opacity:0.6">
            </div>
            <div class="prop-group">
                <label>To</label>
                <input class="prop-input" type="text" value="${escapeHtml(toEl?.text || '?')}" readonly style="opacity:0.6">
            </div>
            <div class="prop-group">
                <label>Curve</label>
                <p style="font-size:12px;color:var(--text-muted);margin-bottom:6px">
                    ${hasBend ? 'Manually adjusted' : 'Auto-routed'} &mdash; drag the <span style="color:var(--primary);font-weight:600">&#9670;</span> handle to reshape
                </p>
                ${hasBend ? '<button class="prop-reset-curve" id="prop-reset-btn"><i class="fas fa-undo"></i> Reset to Auto</button>' : ''}
            </div>
            <button class="prop-delete" id="prop-delete-btn"><i class="fas fa-trash"></i> Delete Connection</button>`;
        $('#prop-reset-btn')?.addEventListener('click', () => {
            delete conn.bendX;
            delete conn.bendY;
            pushHistory();
            renderAll();
            updatePanel();
            toast('Curve reset', 'info');
        });
        $('#prop-delete-btn')?.addEventListener('click', deleteSelected);
    }
}

function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ─── TOOLS ──────────────────────────────────────────────────
function setTool(tool) {
    S.tool = tool;
    cancelConnect();

    // Update toolbar buttons
    $$('.tool-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tool === tool);
    });

    // Update canvas cursor class
    DOM.canvasContainer.className = 'canvas-container';
    if (tool !== 'select') DOM.canvasContainer.classList.add('tool-' + tool);

    setStatus(toolName(tool) + ' tool selected');
}

function toolName(t) {
    return { select: 'Select', pan: 'Pan', actor: 'Actor', usecase: 'Use Case', boundary: 'System Boundary', association: 'Association', include: 'Include', extend: 'Extend', inherit: 'Inherit' }[t] || t;
}

function isConnectionTool(t) {
    return t === 'association' || t === 'include' || t === 'extend' || t === 'inherit';
}

// ─── CONNECTION WORKFLOW ────────────────────────────────────
function startConnect(el) {
    S.connecting = true;
    S.connectSource = el.id;
    DOM.connHint.classList.add('show');
    DOM.canvasContainer.classList.add('connecting');
    setStatus('Click target element to connect');
    // Highlight source
    S.selected.clear();
    S.selected.add(el.id);
    renderAll();
}

function completeConnect(targetEl) {
    if (!S.connectSource || S.connectSource === targetEl.id) {
        cancelConnect();
        return;
    }
    const conn = createConnection(S.tool, S.connectSource, targetEl.id);
    cancelConnect();
    if (conn) {
        toast('Connection created', 'success');
        S.selected.clear();
        S.selected.add(conn.id);
        renderAll();
        updatePanel();
    }
}

function cancelConnect() {
    S.connecting = false;
    S.connectSource = null;
    DOM.connHint.classList.remove('show');
    DOM.connPreview.style.display = 'none';
    DOM.canvasContainer.classList.remove('connecting');
}

function updateConnectionPreview(sx, sy) {
    if (!S.connecting || !S.connectSource) return;
    const fromEl = getElementById(S.connectSource);
    if (!fromEl) return;
    const fc = getCenter(fromEl);
    const screenFrom = canvasToScreen(fc.x, fc.y);
    DOM.connPreview.setAttribute('x1', screenFrom.x - DOM.canvas.getBoundingClientRect().left);
    DOM.connPreview.setAttribute('y1', screenFrom.y - DOM.canvas.getBoundingClientRect().top);
    DOM.connPreview.setAttribute('x2', sx - DOM.canvas.getBoundingClientRect().left);
    DOM.connPreview.setAttribute('y2', sy - DOM.canvas.getBoundingClientRect().top);
    DOM.connPreview.style.display = 'block';
    DOM.connPreview.setAttribute('class', 'connection-preview type-' + S.tool);
}

// ─── EXPORT ─────────────────────────────────────────────────
function exportPNG() {
    const svgClone = prepareSVGForExport();
    const svgStr = new XMLSerializer().serializeToString(svgClone);
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const img = new Image();
    img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = 2; // High DPI
        canvas.width = img.naturalWidth * scale;
        canvas.height = img.naturalHeight * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--canvas-bg').trim() || '#ffffff';
        ctx.fillRect(0, 0, img.naturalWidth, img.naturalHeight);
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);

        canvas.toBlob(pngBlob => {
            downloadBlob(pngBlob, 'uml-diagram.png');
            toast('Exported as PNG', 'success');
        }, 'image/png');
    };
    img.src = url;
}

function exportSVG() {
    const svgClone = prepareSVGForExport();
    const svgStr = '<?xml version="1.0" encoding="UTF-8"?>\n' +
        new XMLSerializer().serializeToString(svgClone);
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    downloadBlob(blob, 'uml-diagram.svg');
    toast('Exported as SVG', 'success');
}

function prepareSVGForExport() {
    // Compute bounding box of all elements
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    S.elements.forEach(el => {
        const b = getBounds(el);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
    });
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 400; maxY = 300; }
    const pad = 40;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2;

    // Clone the SVG
    const svg = DOM.canvas.cloneNode(true);
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    svg.setAttribute('viewBox', `${minX - pad} ${minY - pad} ${w} ${h}`);

    // Remove grid, selection rect, connection preview
    const gridRect = svg.querySelector('#grid-rect');
    if (gridRect) gridRect.remove();
    const selRect = svg.querySelector('#selection-rect');
    if (selRect) selRect.remove();
    const connPrev = svg.querySelector('#connection-preview');
    if (connPrev) connPrev.remove();

    // Set transform to identity
    const tg = svg.querySelector('#canvas-transform');
    if (tg) tg.setAttribute('transform', 'translate(0,0) scale(1)');

    // Remove selection styling
    svg.querySelectorAll('.selected').forEach(el => el.classList.remove('selected'));
    svg.querySelectorAll('.element-selection-box').forEach(el => el.remove());
    svg.querySelectorAll('.resize-handle').forEach(el => el.remove());
    svg.querySelectorAll('.hit-area').forEach(el => el.remove());
    svg.querySelectorAll('.conn-hit').forEach(el => el.remove());
    svg.querySelectorAll('.conn-flow').forEach(el => el.remove());
    svg.querySelectorAll('.spec-badge').forEach(el => el.remove());
    svg.querySelectorAll('.conn-bend-handle').forEach(el => el.remove());

    // Inline computed styles for portability
    const cs = getComputedStyle(document.documentElement);
    const inlineStyles = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    inlineStyles.textContent = `
        text { font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
        .el-actor .actor-body { stroke: ${cs.getPropertyValue('--actor-color')}; stroke-width: 2.5; fill: none; stroke-linecap: round; stroke-linejoin: round; }
        .el-actor .actor-head { stroke: ${cs.getPropertyValue('--actor-color')}; stroke-width: 2.5; fill: ${cs.getPropertyValue('--element-fill')}; }
        .el-actor text { fill: ${cs.getPropertyValue('--text')}; font-size: 13px; font-weight: 500; text-anchor: middle; }
        .el-usecase ellipse { fill: ${cs.getPropertyValue('--usecase-fill')}; stroke: ${cs.getPropertyValue('--usecase-stroke')}; stroke-width: 2; }
        .el-usecase text { fill: ${cs.getPropertyValue('--text')}; font-size: 13px; font-weight: 500; text-anchor: middle; dominant-baseline: central; }
        .el-boundary > rect { fill: ${cs.getPropertyValue('--boundary-fill')}; stroke: ${cs.getPropertyValue('--boundary-stroke')}; stroke-width: 2; stroke-dasharray: 8 4; rx: 8; }
        .el-boundary .boundary-title { fill: ${cs.getPropertyValue('--text')}; font-size: 14px; font-weight: 600; }
        .connection .conn-line { fill: none; stroke: ${cs.getPropertyValue('--connection-color')}; stroke-width: 2; }
        .connection.type-include .conn-line { stroke: ${cs.getPropertyValue('--include-color')}; stroke-dasharray: 8 4; }
        .connection.type-extend .conn-line { stroke: ${cs.getPropertyValue('--extend-color')}; stroke-dasharray: 8 4; }
        .connection .conn-arrow { fill: ${cs.getPropertyValue('--connection-color')}; stroke: none; }
        .connection.type-include .conn-arrow { fill: ${cs.getPropertyValue('--include-color')}; }
        .connection.type-extend .conn-arrow { fill: ${cs.getPropertyValue('--extend-color')}; }
        .connection.type-inherit .conn-line { stroke: ${cs.getPropertyValue('--inherit-color')}; }
        .connection.type-inherit .conn-arrow { fill: ${cs.getPropertyValue('--canvas-bg')}; stroke: ${cs.getPropertyValue('--inherit-color')}; stroke-width: 2; }
        .connection .conn-label { font-size: 11px; font-weight: 500; fill: ${cs.getPropertyValue('--text-secondary')}; text-anchor: middle; }
        .connection .conn-label-bg { fill: ${cs.getPropertyValue('--canvas-bg')}; }
    `;
    svg.querySelector('defs').appendChild(inlineStyles);

    return svg;
}

function downloadBlob(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 100);
}

// ─── SAVE / LOAD ────────────────────────────────────────────
function saveProject() {
    const data = {
        version: 1,
        elements: S.elements,
        connections: S.connections,
        nextId: S.nextId,
        zoom: S.zoom,
        panX: S.panX,
        panY: S.panY,
    };
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    downloadBlob(blob, 'uml-diagram.json');
    toast('Project saved', 'success');
}

function loadProject() {
    DOM.fileInput.click();
}

function handleFileLoad(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
        try {
            const data = JSON.parse(ev.target.result);
            if (!data.elements || !data.connections) throw new Error('Invalid file');
            S.elements = data.elements;
            S.connections = data.connections;
            S.nextId = data.nextId || S.elements.length + S.connections.length + 1;
            // Ensure all use cases have a spec object (backward compat)
            S.elements.forEach(el => {
                if (el.type === 'usecase' && !el.spec) {
                    el.spec = {
                        description: '', actor: '', precondition: '',
                        basicFlow: '', extension: '', postCondition: '',
                        specialRequirement: ''
                    };
                }
            });
            S.zoom = data.zoom || 1;
            S.panX = data.panX || 0;
            S.panY = data.panY || 0;
            S.selected.clear();
            S.history = [];
            S.historyIdx = -1;
            pushHistory();
            updateTransform();
            renderAll();
            updatePanel();
            updateCounts();
            DOM.zoomLabel.textContent = Math.round(S.zoom * 100) + '%';
            toast('Project loaded', 'success');
        } catch (err) {
            toast('Failed to load project: ' + err.message, 'error');
        }
    };
    reader.readAsText(file);
    // Reset so the same file can be loaded again
    DOM.fileInput.value = '';
}

// ─── AUTO-ALIGN ─────────────────────────────────────────────
function autoAlign() {
    if (S.elements.length === 0) return;
    const targets = S.selected.size > 1
        ? S.elements.filter(e => S.selected.has(e.id))
        : S.elements;

    targets.forEach(el => {
        el.x = snap(el.x);
        el.y = snap(el.y);
        if (el.type === 'boundary') {
            el.w = snap(el.w);
            el.h = snap(el.h);
        }
    });
    pushHistory();
    renderAll();
    toast('Aligned to grid', 'info');
}

// ─── DARK MODE ──────────────────────────────────────────────
function toggleDarkMode() {
    S.darkMode = !S.darkMode;
    document.documentElement.setAttribute('data-theme', S.darkMode ? 'dark' : '');
    localStorage.setItem('uml-dark-mode', S.darkMode ? '1' : '0');
    const icon = $('#btn-theme i');
    if (icon) {
        icon.className = S.darkMode ? 'fas fa-sun' : 'fas fa-moon';
    }
    updateGridColors();
    renderAll();
}

function loadDarkMode() {
    const stored = localStorage.getItem('uml-dark-mode');
    if (stored === '1') {
        S.darkMode = true;
        document.documentElement.setAttribute('data-theme', 'dark');
        const icon = $('#btn-theme i');
        if (icon) icon.className = 'fas fa-sun';
    }
}

// ─── TOAST NOTIFICATIONS ────────────────────────────────────
function toast(message, type = 'info') {
    const icons = { success: 'fa-check-circle', error: 'fa-exclamation-circle', info: 'fa-info-circle' };
    const el = document.createElement('div');
    el.className = 'toast toast-' + type;
    el.innerHTML = `<i class="fas ${icons[type] || icons.info}"></i> ${escapeHtml(message)}`;
    DOM.toastContainer.appendChild(el);
    setTimeout(() => {
        el.classList.add('removing');
        setTimeout(() => el.remove(), 200);
    }, 2500);
}

function setStatus(text) {
    if (DOM.statusText) DOM.statusText.textContent = text;
}

// ─── SPECIFICATION EDITOR ───────────────────────────────────
let _specTarget = null;

function openSpecEditor(elId) {
    const el = getElementById(elId);
    if (!el || el.type !== 'usecase') return;
    _specTarget = elId;

    if (!el.spec) {
        el.spec = {
            description: '', actor: '', precondition: '',
            basicFlow: '', extension: '', postCondition: '',
            specialRequirement: ''
        };
    }

    // Auto-populate actor from connected actors if empty
    if (!el.spec.actor.trim()) {
        const connectedActors = S.connections
            .filter(c => c.type === 'association' && (c.fromId === elId || c.toId === elId))
            .map(c => getElementById(c.fromId === elId ? c.toId : c.fromId))
            .filter(a => a && a.type === 'actor')
            .map(a => a.text);
        if (connectedActors.length > 0) {
            el.spec.actor = [...new Set(connectedActors)].join(', ');
        }
    }

    $('#spec-modal-title').textContent = 'Use Case Specification: ' + el.text;
    $('#spec-usecase').value = el.text;
    $('#spec-description').value = el.spec.description;
    $('#spec-actor').value = el.spec.actor;
    $('#spec-precondition').value = el.spec.precondition;
    $('#spec-basicflow').value = el.spec.basicFlow;
    $('#spec-extension').value = el.spec.extension;
    $('#spec-postcondition').value = el.spec.postCondition;
    $('#spec-specialreq').value = el.spec.specialRequirement;

    DOM.specModal.style.display = 'flex';
    setTimeout(() => $('#spec-description')?.focus(), 100);
}

function closeSpecEditor(save) {
    if (save && _specTarget) {
        const el = getElementById(_specTarget);
        if (el && el.spec) {
            el.spec.description = ($('#spec-description')?.value || '').trim();
            el.spec.actor = ($('#spec-actor')?.value || '').trim();
            el.spec.precondition = ($('#spec-precondition')?.value || '').trim();
            el.spec.basicFlow = ($('#spec-basicflow')?.value || '').trim();
            el.spec.extension = ($('#spec-extension')?.value || '').trim();
            el.spec.postCondition = ($('#spec-postcondition')?.value || '').trim();
            el.spec.specialRequirement = ($('#spec-specialreq')?.value || '').trim();
            pushHistory();
            renderAll();
            updatePanel();
            toast('Specification saved', 'success');
        }
    }
    DOM.specModal.style.display = 'none';
    _specTarget = null;
}

// ─── EXPORT SPECIFICATIONS ──────────────────────────────────
function exportSpecifications() {
    const usecases = S.elements.filter(el => el.type === 'usecase');
    if (usecases.length === 0) {
        toast('No use cases found in the diagram', 'error');
        return;
    }
    const incomplete = usecases.filter(el => !isSpecComplete(el));
    if (incomplete.length > 0) {
        toast('Cannot export: ' + incomplete.length + ' use case(s) have incomplete specifications', 'error');
        return;
    }
    const separator = '\n' + '-'.repeat(50) + '\n\n';
    const text = usecases.map(el => {
        const s = el.spec;
        return 'USE CASE SPECIFICATION\n' +
            '======================\n' +
            'Use case: ' + el.text + '\n' +
            'Use case description: ' + s.description + '\n' +
            'Actor: ' + s.actor + '\n' +
            'Precondition: ' + s.precondition + '\n' +
            'Basic flow, successful scenario: ' + s.basicFlow + '\n' +
            'Extension, unsuccessful scenario: ' + s.extension + '\n' +
            'Post condition: ' + s.postCondition + '\n' +
            'Special requirement: ' + s.specialRequirement;
    }).join(separator);

    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    downloadBlob(blob, 'use-case-specifications.txt');
    toast('Specifications exported', 'success');
}

function exportSpecificationsPDF() {
    const usecases = S.elements.filter(el => el.type === 'usecase');
    if (usecases.length === 0) {
        toast('No use cases found in the diagram', 'error');
        return;
    }
    const incomplete = usecases.filter(el => !isSpecComplete(el));
    if (incomplete.length > 0) {
        toast('Cannot export: ' + incomplete.length + ' use case(s) have incomplete specifications', 'error');
        return;
    }

    const cards = usecases.map(el => {
        const s = el.spec;
        const fields = [
            ['Use case', el.text],
            ['Use case description', s.description],
            ['Actor', s.actor],
            ['Precondition', s.precondition],
            ['Basic flow, successful scenario', s.basicFlow],
            ['Extension, unsuccessful scenario', s.extension],
            ['Post condition', s.postCondition],
            ['Special requirement', s.specialRequirement],
        ];
        return '<div class="pdf-card">' +
            '<h2>USE CASE SPECIFICATION</h2>' +
            '<table>' + fields.map(([label, val]) =>
                '<tr><td class="label">' + escapeHtml(label) + '</td>' +
                '<td>' + escapeHtml(val).replace(/\n/g, '<br>') + '</td></tr>'
            ).join('') + '</table></div>';
    }).join('');

    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<title>Use Case Specifications</title>
<style>
  @media print { @page { margin: 1.5cm; } body { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #1e293b; margin: 0; padding: 20px; }
  h1 { font-size: 22px; text-align: center; margin-bottom: 24px; border-bottom: 2px solid #2563eb; padding-bottom: 10px; }
  .pdf-card { page-break-inside: avoid; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 20px; overflow: hidden; }
  .pdf-card h2 { font-size: 14px; letter-spacing: 1px; margin: 0; padding: 10px 16px; background: #f1f5f9; border-bottom: 1px solid #e2e8f0; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 8px 16px; border-bottom: 1px solid #f1f5f9; font-size: 13px; line-height: 1.6; vertical-align: top; }
  td.label { width: 220px; font-weight: 600; color: #475569; white-space: nowrap; background: #f8fafc; }
  tr:last-child td { border-bottom: none; }
</style></head><body>
<h1>Use Case Specifications</h1>
${cards}
<script>window.onload = function() { window.print(); }</script>
</body></html>`;

    const w = window.open('', '_blank');
    if (w) {
        w.document.write(html);
        w.document.close();
        toast('PDF print dialog opened', 'success');
    } else {
        toast('Pop-up blocked — please allow pop-ups for this page', 'error');
    }
}

// ─── SPECIFICATIONS PAGE ────────────────────────────────────
function openSpecsPage() {
    const page = $('#spec-page');
    if (!page) return;
    renderSpecsPage();
    page.style.display = '';
}

function closeSpecsPage() {
    const page = $('#spec-page');
    if (page) page.style.display = 'none';
}

function renderSpecsPage() {
    const body = $('#spec-page-body');
    const countEl = $('#spec-page-count');
    if (!body) return;

    const usecases = S.elements.filter(el => el.type === 'usecase');

    if (countEl) {
        const complete = usecases.filter(el => isSpecComplete(el)).length;
        countEl.textContent = complete + ' / ' + usecases.length + ' complete';
    }

    if (usecases.length === 0) {
        body.innerHTML = `
            <div class="spec-page-empty">
                <i class="fas fa-clipboard-list"></i>
                <h2>No use cases yet</h2>
                <p>Add use cases to your diagram, then come back to fill in their specifications.</p>
            </div>`;
        return;
    }

    // Auto-populate actor fields from connections
    usecases.forEach(el => {
        if (!el.spec) {
            el.spec = { description: '', actor: '', precondition: '', basicFlow: '', extension: '', postCondition: '', specialRequirement: '' };
        }
        if (!el.spec.actor.trim()) {
            const connectedActors = S.connections
                .filter(c => c.type === 'association' && (c.fromId === el.id || c.toId === el.id))
                .map(c => getElementById(c.fromId === el.id ? c.toId : c.fromId))
                .filter(a => a && a.type === 'actor')
                .map(a => a.text);
            if (connectedActors.length > 0) {
                el.spec.actor = [...new Set(connectedActors)].join(', ');
            }
        }
    });

    body.innerHTML = usecases.map(el => {
        if (!el.spec) {
            el.spec = {
                description: '', actor: '', precondition: '',
                basicFlow: '', extension: '', postCondition: '',
                specialRequirement: ''
            };
        }
        const complete = isSpecComplete(el);
        const s = el.spec;
        return `
        <div class="spec-card" data-el-id="${el.id}">
            <div class="spec-card-header">
                <h3 class="spec-card-title"><i class="far fa-circle"></i> ${escapeHtml(el.text)}</h3>
                <span class="spec-card-badge ${complete ? 'complete' : 'incomplete'}">
                    <i class="fas ${complete ? 'fa-check-circle' : 'fa-exclamation-triangle'}"></i>
                    ${complete ? 'Complete' : 'Incomplete'}
                </span>
            </div>
            <div class="spec-card-body">
                <div class="spec-field">
                    <label>Use case</label>
                    <textarea rows="1" readonly>${escapeHtml(el.text)}</textarea>
                </div>
                <div class="spec-field">
                    <label>Use case description</label>
                    <textarea rows="2" data-field="description" placeholder="Describe the use case...">${escapeHtml(s.description)}</textarea>
                </div>
                <div class="spec-field">
                    <label>Actor</label>
                    <textarea rows="1" data-field="actor" placeholder="Primary actor(s)...">${escapeHtml(s.actor)}</textarea>
                </div>
                <div class="spec-field">
                    <label>Precondition</label>
                    <textarea rows="2" data-field="precondition" placeholder="Conditions that must be true before...">${escapeHtml(s.precondition)}</textarea>
                </div>
                <div class="spec-field">
                    <label>Basic flow, successful scenario</label>
                    <textarea rows="3" data-field="basicFlow" placeholder="1. The actor...&#10;2. The system...">${escapeHtml(s.basicFlow)}</textarea>
                </div>
                <div class="spec-field">
                    <label>Extension, unsuccessful scenario</label>
                    <textarea rows="2" data-field="extension" placeholder="2a. If the system detects...">${escapeHtml(s.extension)}</textarea>
                </div>
                <div class="spec-field">
                    <label>Post condition</label>
                    <textarea rows="2" data-field="postCondition" placeholder="State after successful execution...">${escapeHtml(s.postCondition)}</textarea>
                </div>
                <div class="spec-field">
                    <label>Special requirement</label>
                    <textarea rows="2" data-field="specialRequirement" placeholder="Non-functional requirements...">${escapeHtml(s.specialRequirement)}</textarea>
                </div>
            </div>
        </div>`;
    }).join('');

    // Bind textarea change events to save data back to model
    body.querySelectorAll('.spec-card').forEach(card => {
        const elId = card.dataset.elId;
        card.querySelectorAll('textarea[data-field]').forEach(ta => {
            ta.addEventListener('input', () => {
                const el = getElementById(elId);
                if (!el || !el.spec) return;
                el.spec[ta.dataset.field] = ta.value;
                // Update badge live
                const badge = card.querySelector('.spec-card-badge');
                const complete = isSpecComplete(el);
                if (badge) {
                    badge.className = 'spec-card-badge ' + (complete ? 'complete' : 'incomplete');
                    badge.innerHTML = `<i class="fas ${complete ? 'fa-check-circle' : 'fa-exclamation-triangle'}"></i> ${complete ? 'Complete' : 'Incomplete'}`;
                }
                // Update count
                const countEl = $('#spec-page-count');
                if (countEl) {
                    const usecases = S.elements.filter(e => e.type === 'usecase');
                    const done = usecases.filter(e => isSpecComplete(e)).length;
                    countEl.textContent = done + ' / ' + usecases.length + ' complete';
                }
            });
            // Save to history on blur (not every keystroke)
            ta.addEventListener('blur', () => {
                pushHistory();
                renderAll();
            });
        });
    });
}

// ─── CONTEXT MENU ───────────────────────────────────────────
function showContextMenu(e, elementId) {
    e.preventDefault();
    const menu = DOM.contextMenu;
    menu.style.display = 'block';
    menu.style.left = e.clientX + 'px';
    menu.style.top = e.clientY + 'px';

    // Adjust if near edge
    requestAnimationFrame(() => {
        const r = menu.getBoundingClientRect();
        if (r.right > window.innerWidth) menu.style.left = (e.clientX - r.width) + 'px';
        if (r.bottom > window.innerHeight) menu.style.top = (e.clientY - r.height) + 'px';
    });

    // Select the element if not already selected
    if (!S.selected.has(elementId)) {
        S.selected.clear();
        S.selected.add(elementId);
        renderAll();
        updatePanel();
    }

    // Show/hide use-case-only items
    const el = getElementById(elementId);
    const isUseCase = el && el.type === 'usecase';
    menu.querySelectorAll('.ctx-usecase-only').forEach(btn => {
        btn.style.display = isUseCase ? '' : 'none';
    });

    // Bind actions
    menu.querySelectorAll('button').forEach(btn => {
        btn.onclick = () => {
            hideContextMenu();
            const action = btn.dataset.action;
            if (action === 'edit') {
                const el = getElementById(elementId);
                if (el) showInlineEditor(el);
            } else if (action === 'edit-spec') {
                openSpecEditor(elementId);
            } else if (action === 'duplicate') {
                duplicateElement(elementId);
            } else if (action === 'bring-front') {
                bringToFront(elementId);
            } else if (action === 'send-back') {
                sendToBack(elementId);
            } else if (action === 'delete') {
                deleteSelected();
            }
        };
    });
}

function hideContextMenu() {
    DOM.contextMenu.style.display = 'none';
}

// ─── MOUSE EVENT HANDLERS ───────────────────────────────────
function onCanvasMouseDown(e) {
    // Ignore right-click (handled by contextmenu)
    if (e.button === 2) return;
    hideContextMenu();
    hideInlineEditor(true);

    const r = DOM.canvas.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY;
    const { x: cx, y: cy } = screenToCanvas(sx, sy);

    // Middle mouse button = pan
    if (e.button === 1) {
        e.preventDefault();
        startPan(sx, sy);
        return;
    }

    // Pan tool
    if (S.tool === 'pan') {
        startPan(sx, sy);
        return;
    }

    // Check bend handle BEFORE any tool-specific logic — works with any tool
    const bendConn = hitTestBendHandle(cx, cy);
    if (bendConn) {
        S.bendDragging = true;
        S.bendConnId = bendConn.id;
        DOM.canvasContainer.style.cursor = 'grabbing';
        return;
    }

    // Connection tools
    if (isConnectionTool(S.tool)) {
        const el = hitTest(cx, cy);
        if (el) {
            if (S.connecting) {
                completeConnect(el);
            } else {
                startConnect(el);
            }
        } else if (S.connecting) {
            cancelConnect();
        }
        return;
    }

    // Element creation tools
    if (S.tool === 'actor' || S.tool === 'usecase' || S.tool === 'boundary') {
        // If clicking on an existing non-boundary element, select it instead
        // of creating a new one. Boundaries are excluded so you can place
        // actors/usecases inside them.
        const existingEl = hitTest(cx, cy);
        if (existingEl && existingEl.type !== 'boundary') {
            if (e.shiftKey) {
                S.selected.has(existingEl.id) ? S.selected.delete(existingEl.id) : S.selected.add(existingEl.id);
            } else {
                S.selected.clear();
                S.selected.add(existingEl.id);
            }
            renderAll();
            updatePanel();
            startDrag(existingEl, cx, cy);
            return;
        }

        let px = cx, py = cy;
        if (S.tool === 'boundary') {
            px = snap(cx - CFG.BOUNDARY_W / 2);
            py = snap(cy - CFG.BOUNDARY_H / 2);
        }
        const el = createElement(S.tool, S.tool === 'boundary' ? px : cx, S.tool === 'boundary' ? py : cy);
        S.selected.clear();
        S.selected.add(el.id);
        renderAll();
        updatePanel();
        // Stay on the tool (shift held) or switch to select
        if (!e.shiftKey) setTool('select');
        toast(toolName(el.type) + ' placed', 'success');
        return;
    }

    // Select tool
    if (S.tool === 'select') {
        const el = hitTest(cx, cy);

        // Check if clicking on a resize handle of a selected boundary
        if (el && el.type === 'boundary' && S.selected.has(el.id)) {
            const handle = hitTestResizeHandle(el, cx, cy);
            if (handle) {
                startResize(el, handle, cx, cy);
                return;
            }
        }

        // Check connection hit
        if (!el) {
            const conn = hitTestConnection(cx, cy);
            if (conn) {
                if (e.shiftKey) {
                    S.selected.has(conn.id) ? S.selected.delete(conn.id) : S.selected.add(conn.id);
                } else {
                    S.selected.clear();
                    S.selected.add(conn.id);
                }
                renderAll();
                updatePanel();
                return;
            }
        }

        if (el) {
            if (e.shiftKey) {
                // Toggle selection
                S.selected.has(el.id) ? S.selected.delete(el.id) : S.selected.add(el.id);
                renderAll();
                updatePanel();
            } else {
                if (!S.selected.has(el.id)) {
                    S.selected.clear();
                    S.selected.add(el.id);
                    renderAll();
                    updatePanel();
                }
                // Start drag
                startDrag(el, cx, cy);
            }
        } else {
            // Start rubber band selection
            if (!e.shiftKey) deselectAll();
            S.rubberBand = true;
            S.rbStartX = sx - r.left;
            S.rbStartY = sy - r.top;
            DOM.selectionRect.setAttribute('x', S.rbStartX);
            DOM.selectionRect.setAttribute('y', S.rbStartY);
            DOM.selectionRect.setAttribute('width', 0);
            DOM.selectionRect.setAttribute('height', 0);
            DOM.selectionRect.style.display = 'block';
        }
    }
}

function onCanvasMouseMove(e) {
    const r = DOM.canvas.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY;
    const { x: cx, y: cy } = screenToCanvas(sx, sy);

    // Update status bar coordinates
    if (DOM.statusCoords) {
        DOM.statusCoords.textContent = `${Math.round(cx)}, ${Math.round(cy)}`;
    }

    // Panning
    if (S.panning) {
        S.panX = S.panOriginX + (sx - S.panStartX);
        S.panY = S.panOriginY + (sy - S.panStartY);
        updateTransform();
        return;
    }

    // Bend dragging (connection control point)
    if (S.bendDragging) {
        const conn = getConnectionById(S.bendConnId);
        if (conn) {
            conn.bendX = S.snapOn ? snap(cx) : cx;
            conn.bendY = S.snapOn ? snap(cy) : cy;
            renderConnections();
        }
        return;
    }

    // Resizing
    if (S.resizing) {
        onResize(cx, cy);
        return;
    }

    // Dragging
    if (S.dragging) {
        onDrag(cx, cy);
        return;
    }

    // Rubber band
    if (S.rubberBand) {
        updateRubberBand(sx - r.left, sy - r.top);
        return;
    }

    // Connection preview
    if (S.connecting) {
        updateConnectionPreview(sx, sy);
        return;
    }

    // Check bend handle hover — works with any tool
    const bendHover = hitTestBendHandle(cx, cy);
    if (bendHover) {
        DOM.canvasContainer.style.cursor = 'grab';
        return;
    }

    // Hover cursor for resize handles and element hover
    if (S.tool === 'select' || S.tool === 'actor' || S.tool === 'usecase' || S.tool === 'boundary') {
        const el = hitTest(cx, cy);
        if (el && el.type === 'boundary' && S.selected.has(el.id)) {
            const handle = hitTestResizeHandle(el, cx, cy);
            if (handle) {
                DOM.canvasContainer.style.cursor = handle.cursor + '-resize';
                return;
            }
        }
        if (S.tool === 'select') {
            DOM.canvasContainer.style.cursor = el ? 'move' : '';
        } else {
            // Creation tools: show move on non-boundary elements, crosshair otherwise
            DOM.canvasContainer.style.cursor = (el && el.type !== 'boundary') ? 'move' : 'crosshair';
        }
    }
}

function onCanvasMouseUp(e) {
    const r = DOM.canvas.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY;

    if (S.bendDragging) {
        S.bendDragging = false;
        S.bendConnId = null;
        DOM.canvasContainer.style.cursor = '';
        pushHistory();
        renderAll();
        updatePanel();
        return;
    }

    if (S.panning) {
        endPan();
        return;
    }

    if (S.resizing) {
        endResize();
        return;
    }

    if (S.dragging) {
        endDrag();
        return;
    }

    if (S.rubberBand) {
        S.rubberBand = false;
        finishRubberBand(sx - r.left, sy - r.top);
        return;
    }
}

function onCanvasDblClick(e) {
    const { x: cx, y: cy } = screenToCanvas(e.clientX, e.clientY);

    // Double-click on a bend handle resets it to auto
    const bendConn = hitTestBendHandle(cx, cy);
    if (bendConn && bendConn.bendX !== undefined) {
        delete bendConn.bendX;
        delete bendConn.bendY;
        pushHistory();
        renderAll();
        updatePanel();
        toast('Curve reset', 'info');
        return;
    }

    // Double-click on spec badge opens spec editor
    const target = e.target;
    if (target && target.closest('.spec-badge')) {
        const g = target.closest('[data-id]');
        if (g) {
            openSpecEditor(g.dataset.id);
            return;
        }
    }

    const el = hitTest(cx, cy);
    if (el) {
        showInlineEditor(el);
    }
}

function onCanvasContextMenu(e) {
    e.preventDefault();
    const { x: cx, y: cy } = screenToCanvas(e.clientX, e.clientY);
    const el = hitTest(cx, cy);
    if (el) {
        showContextMenu(e, el.id);
    } else {
        hideContextMenu();
    }
}

function onCanvasWheel(e) {
    e.preventDefault();
    const r = DOM.canvas.getBoundingClientRect();
    const cx = e.clientX - r.left;
    const cy = e.clientY - r.top;
    const delta = -e.deltaY * CFG.ZOOM_WHEEL_FACTOR;
    setZoom(S.zoom * (1 + delta * 3), cx, cy);
}

// ─── PAN ────────────────────────────────────────────────────
function startPan(sx, sy) {
    S.panning = true;
    S.panStartX = sx;
    S.panStartY = sy;
    S.panOriginX = S.panX;
    S.panOriginY = S.panY;
    DOM.canvasContainer.classList.add('panning');
}

function endPan() {
    S.panning = false;
    DOM.canvasContainer.classList.remove('panning');
}

// ─── KEYBOARD SHORTCUTS ─────────────────────────────────────
function onKeyDown(e) {
    // Close spec modal on Escape — suppress all shortcuts while open
    if (DOM.specModal && DOM.specModal.style.display !== 'none') {
        if (e.key === 'Escape') closeSpecEditor(false);
        return;
    }

    // Close specs page on Escape — suppress all shortcuts while open
    const specPage = $('#spec-page');
    if (specPage && specPage.style.display !== 'none') {
        if (e.key === 'Escape') closeSpecsPage();
        return;
    }

    // Don't intercept when editing text
    if (S.editing || document.activeElement?.matches('input, textarea, [contenteditable]')) {
        if (e.key === 'Escape') hideInlineEditor(false);
        if (e.key === 'Enter' && !e.shiftKey && document.activeElement === DOM.inlineEditor) {
            e.preventDefault();
            hideInlineEditor(true);
        }
        return;
    }

    const ctrl = e.ctrlKey || e.metaKey;

    // Ctrl combos
    if (ctrl) {
        switch (e.key.toLowerCase()) {
            case 'z': e.preventDefault(); if (e.shiftKey) redo(); else undo(); return;
            case 'y': e.preventDefault(); redo(); return;
            case 'a': e.preventDefault(); selectAll(); return;
            case 's': e.preventDefault(); saveProject(); return;
            case 'o': e.preventDefault(); loadProject(); return;
            case '0': e.preventDefault(); fitToView(); return;
        }
        if (e.key === '=' || e.key === '+') { e.preventDefault(); zoomIn(); return; }
        if (e.key === '-') { e.preventDefault(); zoomOut(); return; }
        return;
    }

    switch (e.key) {
        case 'Delete':
        case 'Backspace':
            e.preventDefault(); deleteSelected(); break;
        case 'Escape':
            if (S.connecting) cancelConnect();
            else { deselectAll(); setTool('select'); }
            break;
        case 'v': case 'V': setTool('select'); break;
        case 'h': case 'H': setTool('pan'); break;
        case 'a': case 'A': setTool('actor'); break;
        case 'u': case 'U': setTool('usecase'); break;
        case 'b': case 'B': setTool('boundary'); break;
        case 'l': case 'L': setTool('association'); break;
        case 'i': case 'I': setTool('include'); break;
        case 'e': case 'E': setTool('extend'); break;
        case 'r': case 'R': setTool('inherit'); break;
        case 'g': case 'G': toggleGrid(); break;
        case 's': case 'S': toggleSnap(); break;
        case 'd': case 'D': toggleDarkMode(); break;
        // Arrow keys to nudge
        case 'ArrowUp':
            e.preventDefault(); nudgeSelected(0, -CFG.GRID); break;
        case 'ArrowDown':
            e.preventDefault(); nudgeSelected(0, CFG.GRID); break;
        case 'ArrowLeft':
            e.preventDefault(); nudgeSelected(-CFG.GRID, 0); break;
        case 'ArrowRight':
            e.preventDefault(); nudgeSelected(CFG.GRID, 0); break;
    }

    // Space for temporary pan mode
    if (e.key === ' ' && !e.repeat) {
        e.preventDefault();
        S._prevTool = S.tool;
        setTool('pan');
    }
}

function onKeyUp(e) {
    if (e.key === ' ' && S._prevTool) {
        setTool(S._prevTool);
        S._prevTool = null;
    }
}

function nudgeSelected(dx, dy) {
    if (S.selected.size === 0) return;
    S.selected.forEach(id => {
        const el = getElementById(id);
        if (el) { el.x += dx; el.y += dy; }
    });
    pushHistory();
    renderAll();
}

function toggleGrid() {
    S.showGrid = !S.showGrid;
    DOM.canvas.classList.toggle('grid-hidden', !S.showGrid);
    $('#btn-grid')?.classList.toggle('active', S.showGrid);
    toast(S.showGrid ? 'Grid shown' : 'Grid hidden', 'info');
}

function toggleSnap() {
    S.snapOn = !S.snapOn;
    $('#btn-snap')?.classList.toggle('active', S.snapOn);
    toast(S.snapOn ? 'Snap enabled' : 'Snap disabled', 'info');
}

// ─── TOOLBAR BUTTON BINDING ────────────────────────────────
function bindToolbar() {
    // Tool buttons
    $$('.tool-btn').forEach(btn => {
        btn.addEventListener('click', () => setTool(btn.dataset.tool));
    });

    // Action buttons
    $('#btn-undo')?.addEventListener('click', undo);
    $('#btn-redo')?.addEventListener('click', redo);
    $('#btn-align')?.addEventListener('click', autoAlign);
    $('#btn-grid')?.addEventListener('click', toggleGrid);
    $('#btn-snap')?.addEventListener('click', toggleSnap);
    $('#btn-zoom-in')?.addEventListener('click', zoomIn);
    $('#btn-zoom-out')?.addEventListener('click', zoomOut);
    $('#btn-zoom-fit')?.addEventListener('click', fitToView);
    $('#btn-save')?.addEventListener('click', saveProject);
    $('#btn-load')?.addEventListener('click', loadProject);
    $('#btn-theme')?.addEventListener('click', toggleDarkMode);

    // Specs page
    $('#btn-specs')?.addEventListener('click', openSpecsPage);
    $('#spec-page-back')?.addEventListener('click', closeSpecsPage);
    const specExportBtn = $('#spec-page-export-btn');
    const specExportMenu = $('#spec-export-menu');
    specExportBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        specExportMenu?.classList.toggle('show');
    });
    specExportMenu?.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            specExportMenu.classList.remove('show');
            if (btn.dataset.specExport === 'txt') exportSpecifications();
            else if (btn.dataset.specExport === 'pdf') exportSpecificationsPDF();
        });
    });

    // Export dropdown
    const exportBtn = $('#btn-export');
    exportBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        DOM.exportMenu.classList.toggle('show');
    });
    DOM.exportMenu?.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            DOM.exportMenu.classList.remove('show');
            if (btn.dataset.export === 'png') exportPNG();
            else if (btn.dataset.export === 'svg') exportSVG();
            else if (btn.dataset.export === 'specs') exportSpecifications();
            else if (btn.dataset.export === 'specs-pdf') exportSpecificationsPDF();
        });
    });

    // File input
    DOM.fileInput?.addEventListener('change', handleFileLoad);

    // Panel toggle
    DOM.panelToggle?.addEventListener('click', () => {
        DOM.propertiesPanel.classList.toggle('collapsed');
    });

    // Close dropdowns on click outside
    document.addEventListener('click', () => {
        DOM.exportMenu?.classList.remove('show');
        $('#spec-export-menu')?.classList.remove('show');
        hideContextMenu();
    });

    // Inline editor events
    DOM.inlineEditor?.addEventListener('blur', () => hideInlineEditor(true));
    DOM.inlineEditor?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            hideInlineEditor(true);
        }
        if (e.key === 'Escape') {
            hideInlineEditor(false);
        }
        e.stopPropagation();
    });

    // Spec editor modal events
    $('#spec-save')?.addEventListener('click', () => closeSpecEditor(true));
    $('#spec-cancel')?.addEventListener('click', () => closeSpecEditor(false));
    $('#spec-modal-close')?.addEventListener('click', () => closeSpecEditor(false));
    DOM.specModal?.addEventListener('click', (e) => {
        if (e.target === DOM.specModal) closeSpecEditor(false);
    });
}

// ─── CANVAS EVENT BINDING ───────────────────────────────────
function bindCanvas() {
    const c = DOM.canvasContainer;
    c.addEventListener('mousedown', onCanvasMouseDown);
    window.addEventListener('mousemove', onCanvasMouseMove);
    window.addEventListener('mouseup', onCanvasMouseUp);
    c.addEventListener('dblclick', onCanvasDblClick);
    c.addEventListener('contextmenu', onCanvasContextMenu);
    c.addEventListener('wheel', onCanvasWheel, { passive: false });

    // Touch support for tablet
    let touchStartDist = null;
    let touchStartZoom = null;
    c.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2) {
            // Pinch zoom start
            touchStartDist = distance(
                e.touches[0].clientX, e.touches[0].clientY,
                e.touches[1].clientX, e.touches[1].clientY
            );
            touchStartZoom = S.zoom;
            e.preventDefault();
        } else if (e.touches.length === 1) {
            const touch = e.touches[0];
            onCanvasMouseDown({ clientX: touch.clientX, clientY: touch.clientY, button: 0, shiftKey: false, preventDefault: () => {} });
        }
    }, { passive: false });

    c.addEventListener('touchmove', (e) => {
        if (e.touches.length === 2 && touchStartDist) {
            const newDist = distance(
                e.touches[0].clientX, e.touches[0].clientY,
                e.touches[1].clientX, e.touches[1].clientY
            );
            const scale = newDist / touchStartDist;
            const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            const r = DOM.canvas.getBoundingClientRect();
            setZoom(touchStartZoom * scale, midX - r.left, midY - r.top);
            e.preventDefault();
        } else if (e.touches.length === 1) {
            const touch = e.touches[0];
            onCanvasMouseMove({ clientX: touch.clientX, clientY: touch.clientY });
        }
    }, { passive: false });

    c.addEventListener('touchend', (e) => {
        touchStartDist = null;
        onCanvasMouseUp({ clientX: 0, clientY: 0 });
    });
}

// ─── INITIALIZATION ─────────────────────────────────────────
function init() {
    cacheDom();
    loadDarkMode();
    updateGridColors();
    bindToolbar();
    bindCanvas();

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);

    // Initial state
    pushHistory();
    updateTransform();
    renderAll();
    updateCounts();
    updateUndoRedoButtons();

    setStatus('Ready — select a tool to begin');
}

// Boot
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

})();
