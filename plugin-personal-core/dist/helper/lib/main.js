import { BrowserWindow, Menu, app, clipboard, dialog, globalShortcut, ipcMain, nativeTheme, screen, shell } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createConnection } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTapDetector } from "../../../lib/voice/voice-gesture.js";
//#region src/avatar.ts
/**
* Avatar messages from the host.
* The host owns what the avatar is; the helper only turns that into something the
* ball page can load: a relative asset path, the uploaded bytes, or nothing (the
* GIF that ships with the page).
*/
/** `kind: 'preset'` sources: a plain relative GIF path, never a URL scheme or a parent hop. */
const PRESET_SRC = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9_-]+)*\.gif$/;
function readAvatarChoice(record) {
	if (record.kind === "preset" && typeof record.src === "string" && PRESET_SRC.test(record.src)) return {
		kind: "preset",
		src: record.src
	};
	const version = typeof record.version === "number" && Number.isFinite(record.version) ? Math.trunc(record.version) : 0;
	if (record.kind === "custom" && version > 0) return {
		kind: "custom",
		version
	};
	return { kind: "default" };
}
//#endregion
//#region src/chrome-windows.ts
/**
* One native window id from an Electron handle buffer.
* A Windows `HWND` is pointer sized. The host compares this value against the ids its own
* `EnumWindows` walk produces, which are the same pointer values as JS numbers.
* @param handle - buffer from `getNativeWindowHandle`.
* @returns the id, or undefined when the buffer is too small or holds no usable id.
*/
function windowIdFromHandle(handle) {
	const id = handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.length >= 4 ? handle.readUInt32LE(0) : NaN;
	if (!Number.isSafeInteger(id) || id <= 0) return void 0;
	return id;
}
/**
* Ids for the helper's chrome windows, for the host's capture exclusion list.
* @param windows - ball, selection toolbar, and observation frame; any may be missing.
* @param platform - the helper's `process.platform`.
* @returns unique ids, empty on every platform other than Windows.
*/
function collectChromeWindowIds(windows, platform) {
	if (platform !== "win32") return [];
	const ids = [];
	for (const window of windows) {
		if (window === void 0) continue;
		let id;
		try {
			id = windowIdFromHandle(window.getNativeWindowHandle());
		} catch {
			id = void 0;
		}
		if (id !== void 0 && !ids.includes(id)) ids.push(id);
	}
	return ids;
}
const DEFAULT_PANEL_SIZE = {
	width: 320,
	height: 420
};
const PANEL_MIN_SIZE = {
	width: 320,
	height: 280
};
/** Content area of the expanded panel; the window adds 24px of transparent chrome. */
let panelSize = {
	...DEFAULT_PANEL_SIZE
};
function panelWindowSize() {
	return {
		width: panelSize.width + 24,
		height: panelSize.height + 24
	};
}
/**
 * P3 F4: content size of a real panel window, or undefined for collapsed/peek-sized
 * bounds. Keeps every persistence path from writing non-panel geometry.
 */
function panelSizeFromBounds(bounds, stripWidth = 0) {
	if (isCollapsed(bounds) || isPeekBounds(bounds)) return void 0;
	const width = Math.round(bounds.width - 24 - stripWidth);
	const height = Math.round(bounds.height - 24);
	if (width < PANEL_MIN_SIZE.width || height < PANEL_MIN_SIZE.height) return void 0;
	return {
		width: Math.min(1400, width),
		height: Math.min(1000, height)
	};
}
const BELOW_CENTER = .08;
const DOCK_DRAG_OFF = Math.round(24);
function clamp$1(value, min, max) {
	return Math.min(Math.max(value, min), Math.max(min, max));
}
function collapsedWindowBounds(ball) {
	return {
		x: ball.x - 12,
		y: ball.y - 12,
		width: 96,
		height: 96
	};
}
function panelSizeFile() {
	return join(app.getPath("userData"), "panel-size.json");
}
function loadPanelSize() {
	try {
		const raw = JSON.parse(readFileSync(panelSizeFile(), "utf8"));
		const width = Math.round(raw?.width);
		const height = Math.round(raw?.height);
		if (!Number.isFinite(width) || !Number.isFinite(height)) return;
		const workArea = screen.getPrimaryDisplay().workArea;
		panelSize = {
			width: Math.min(workArea.width - 24, 1400, Math.max(PANEL_MIN_SIZE.width, width)),
			height: Math.min(workArea.height - 24, 1000, Math.max(PANEL_MIN_SIZE.height, height))
		};
	} catch {}
}
function savePanelSize() {
	try {
		mkdirSync(dirname(panelSizeFile()), { recursive: true });
		writeFileSync(panelSizeFile(), `${JSON.stringify(panelSize)}\n`, "utf8");
	} catch {}
}
/**
* Chromium turns a DIP window size into device pixels with an enclosing rect, then
* converts back the same way. Whenever `size * scaleFactor` is not an integer
* (120% is 115.2), a 96px ball window reads back 97. The panel is hundreds of
* pixels larger, so a few DIP still cannot be the panel. 150% keeps 96 exactly
* (`96 * 1.5 = 144`) but still pulls a window that would hang past the screen
* back inside, which the dock decision handles separately.
*/
const BALL_WINDOW_SLOP = 4;
function isCollapsed(bounds) {
	return bounds.width <= 100 && bounds.height <= 100;
}
/** The full ball window, as drawn by a collapsed ball or a slide still in flight. */
function drawsBall(bounds) {
	return Math.abs(bounds.width - 96) <= BALL_WINDOW_SLOP && Math.abs(bounds.height - 96) <= BALL_WINDOW_SLOP;
}
function clampWindowOrigin(value, workOrigin, workSize, windowSize) {
	return clamp$1(value, workOrigin - 12, workOrigin + workSize - windowSize + 12);
}
/**
* Which outer display edge the ball reaches on release; contact within
* {@link DOCK_OVERLAP} docks. An edge that touches another display is a seam,
* not a place to dock.
*/
function dockSideForBallOrigin(ball, bounds, displays = []) {
	const leftGap = bounds.x - ball.x;
	const rightGap = ball.x + 72 - (bounds.x + bounds.width);
	let side;
	if (leftGap >= rightGap && leftGap >= -3) side = "left";
	else if (rightGap > leftGap && rightGap >= -3) side = "right";
	if (side === void 0 || edgeTouchesDisplay(side, bounds, displays)) return void 0;
	return side;
}
function edgeTouchesDisplay(side, bounds, displays) {
	const edge = side === "left" ? bounds.x : bounds.x + bounds.width;
	for (const other of displays) {
		if (sameRect(other, bounds)) continue;
		const otherEdge = side === "left" ? other.x + other.width : other.x;
		if (Math.abs(otherEdge - edge) > 8) continue;
		const top = Math.max(bounds.y, other.y);
		if (Math.min(bounds.y + bounds.height, other.y + other.height) > top) return true;
	}
	return false;
}
function sameRect(left, right) {
	return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}
/**
* Hittable strip for a docked tab, flush with a work-area edge: a side taskbar lives outside
* the work area, so a tab on the display bounds would sit under it.
*/
function dockedTabBounds(side, ballY, workArea) {
	const y = clamp$1(Math.round(ballY - 8), workArea.y, workArea.y + workArea.height - 88);
	return {
		x: side === "left" ? workArea.x : workArea.x + workArea.width - 34,
		y,
		width: 34,
		height: 88
	};
}
/** Panel growth that keeps the expanded overlay on the open side of the ball. */
function expandDirection(ball, workArea) {
	return {
		horizontal: ball.x + 36 - workArea.x > workArea.width / 2 ? "left" : "right",
		vertical: ball.y - workArea.y < panelSize.height - 72 ? "down" : "up"
	};
}
/** Ball top-left recovered from an expanded window and its growth direction. */
function ballOriginFromWindow(bounds, direction) {
	return {
		x: direction.horizontal === "left" ? bounds.x + bounds.width - 12 - 72 : bounds.x + 12,
		y: direction.vertical === "up" ? bounds.y + bounds.height - 12 - 72 : bounds.y + 12
	};
}
/** Keep a 72px ball fully inside a work area. */
function clampedBallOrigin(ball, workArea) {
	return {
		x: clamp$1(ball.x, workArea.x, workArea.x + workArea.width - 72),
		y: clamp$1(ball.y, workArea.y, workArea.y + workArea.height - 72)
	};
}
/** Collapsed origin on the work-area right edge, slightly below vertical center. */
function defaultFloatingBallOrigin(workArea) {
	const x = workArea.x + workArea.width - 72;
	const y = workArea.y + (workArea.height - 72) / 2 + workArea.height * BELOW_CENTER;
	return clampedBallOrigin({
		x: Math.round(x),
		y: Math.round(y)
	}, workArea);
}
function overlayBoundsFromBall(ball, direction, stripWidth = 0) {
	const size = panelWindowSize();
	return {
		x: direction.horizontal === "left" ? ball.x - (panelSize.width - 72) - 12 - stripWidth : ball.x - 12,
		y: direction.vertical === "up" ? ball.y - (panelSize.height - 72) - 12 : ball.y - 12,
		width: size.width + stripWidth,
		height: size.height
	};
}
function expandedOverlayBounds(ball, workArea, stripWidth = 0) {
	const direction = expandDirection(ball, workArea);
	const unclamped = overlayBoundsFromBall(ball, direction, stripWidth);
	return {
		x: clampWindowOrigin(unclamped.x, workArea.x, workArea.width, unclamped.width),
		y: clampWindowOrigin(unclamped.y, workArea.y, workArea.height, unclamped.height),
		width: unclamped.width,
		height: unclamped.height,
		...direction
	};
}
function clampBallY(ballY, bounds) {
	return clamp$1(Math.round(ballY), bounds.y, bounds.y + bounds.height - 72);
}
function offScreenBallOrigin(side, ballY, bounds) {
	const y = clampBallY(ballY, bounds);
	return {
		x: side === "left" ? bounds.x - 72 - 2 : bounds.x + bounds.width + 2,
		y
	};
}
/** Ball origin of a slide-in, inside the work area: side taskbars live outside it. */
function insideBallOrigin(side, ballY, display) {
	return {
		x: side === "left" ? display.workArea.x + 5 : display.workArea.x + display.workArea.width - 72 - 5,
		y: clamp$1(Math.round(ballY), display.workArea.y, display.workArea.y + display.workArea.height - 72)
	};
}
function staysDocked(side, cursorX, bounds) {
	if (side === "right") return cursorX >= bounds.x + bounds.width - DOCK_DRAG_OFF;
	return cursorX <= bounds.x + DOCK_DRAG_OFF;
}
function easeInOutCubic(t) {
	return t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}
function easeOutCubic(t) {
	return 1 - (1 - t) ** 3;
}
function lerpRect(start, end, t) {
	return {
		x: Math.round(start.x + (end.x - start.x) * t),
		y: Math.round(start.y + (end.y - start.y) * t),
		width: Math.round(start.width + (end.width - start.width) * t),
		height: Math.round(start.height + (end.height - start.height) * t)
	};
}
/** Initial collapsed window, including the transparent chrome around the ball. */
function initialWindowBounds(workArea) {
	return collapsedWindowBounds(defaultFloatingBallOrigin(workArea));
}
/**
* Owns expand direction and dock state for one overlay window.
* Dock is committed on pointer-up, not while the ball is still moving.
*/
var FloatingPlacement = class {
	window;
	displayAt;
	displayBounds;
	direction = {
		horizontal: "left",
		vertical: "up"
	};
	docked;
	stripWidth = 0;
	anim = 0;
	/** Cursor offset inside the ball, recorded at press and kept for the whole gesture. */
	grab;
	/** Set once the renderer reports that the gesture passed the drag threshold. */
	dragging = false;
	/**
	* Ball origin last requested. The OS read-back is not a safe dock input on
	* Windows once the scale is above 100%: the window is kept inside the monitor,
	* so the 12px transparent chrome leaves the ball a chrome-width short of the
	* edge it was aimed at.
	*/
	placedOrigin;
	constructor(window, displayAt, displayBounds = () => []) {
		this.window = window;
		this.displayAt = displayAt;
		this.displayBounds = displayBounds;
	}
	/** Ball origin of a collapsed window, from the window bounds the OS applied. */
	collapsedBallOrigin() {
		const bounds = this.window.getBounds();
		return {
			x: bounds.x + 12,
			y: bounds.y + 12
		};
	}
	/** Resize between the ball and the panel while keeping the ball origin fixed. */
	setExpanded(expanded) {
		this.anim += 1;
		// P3 R4a: any expand-state change leaves the maximized layout first, so the
		// ball origin below reads the restored pre-maximize window, not the work area.
		restoreFromMaximize();
		this.window.setResizable(expanded);
		const bounds = this.window.getBounds();
		const display = this.displayAt(center(bounds));
		if (expanded) {
			const origin = this.currentBallOrigin();
			this.docked = void 0;
			const next = expandedOverlayBounds(origin, display.workArea, this.stripWidth);
			this.direction = {
				horizontal: next.horizontal,
				vertical: next.vertical
			};
			this.window.setBounds({
				x: next.x,
				y: next.y,
				width: next.width,
				height: next.height
			});
			return {
				expanded: true,
				...this.direction,
				docked: void 0,
				strip: this.stripWidth
			};
		}
		if (this.docked) {
			this.applyTab(this.docked.side, this.docked.y, display.workArea);
			return {
				expanded: false,
				...this.direction,
				docked: this.docked.side,
				strip: this.stripWidth
			};
		}
		const origin = clampedBallOrigin(this.currentBallOrigin(), display.workArea);
		this.window.setBounds(collapsedWindowBounds(origin));
		return {
			expanded: false,
			...this.direction,
			docked: void 0,
			strip: this.stripWidth
		};
	}
	/**
	* Reserve (or free) bookmark-strip width on the far edge. While expanded the
	* window re-bounds immediately around the fixed ball origin; while collapsed
	* the value is stored for the next expand.
	*/
	setStrip(width) {
		const next = Math.max(0, Math.round(width));
		if (next === this.stripWidth) return {
			expanded: !isCollapsed(this.window.getBounds()) && !isPeekBounds(this.window.getBounds()) && !this.docked,
			...this.direction,
			docked: this.docked?.side,
			strip: this.stripWidth
		};
		this.stripWidth = next;
		const bounds = this.window.getBounds();
		// P3 R5: a peek-sized window is "collapsed" for strip purposes — the strip
		// re-bounds only real panels and is applied on the next expand instead.
		if (!isCollapsed(bounds) && !isPeekBounds(bounds) && !this.docked && !maximized) {
			const display = this.displayAt(center(bounds));
			const nextBounds = expandedOverlayBounds(this.currentBallOrigin(), display.workArea, this.stripWidth);
			this.direction = {
				horizontal: nextBounds.horizontal,
				vertical: nextBounds.vertical
			};
			this.window.setBounds({
				x: nextBounds.x,
				y: nextBounds.y,
				width: nextBounds.width,
				height: nextBounds.height
			});
		}
		return {
			expanded: !isCollapsed(this.window.getBounds()) && !isPeekBounds(this.window.getBounds()) && !this.docked,
			...this.direction,
			docked: this.docked?.side,
			strip: this.stripWidth
		};
	}
	/**
	* Move so the 72px ball origin follows `(x, y)`.
	* A collapsed ball may hang past a display edge. Dock is committed by {@link clamp}.
	*/
	move(x, y, canDock = true) {
		// P3 R4a: dragging off a maximized panel first restores the saved panel bounds,
		// like dragging the title bar of a native maximized window.
		restoreFromMaximize();
		const origin = {
			x: Math.round(x),
			y: Math.round(y)
		};
		this.placedOrigin = origin;
		// P3 R5: dragging out of a quota peek follows the collapsed-ball path, never
		// the expanded-overlay path a peek-sized window would otherwise select.
		if (!isCollapsed(this.window.getBounds()) && !isPeekBounds(this.window.getBounds()) && this.docked === void 0) {
			const direction = this.direction;
			this.window.setBounds(overlayBoundsFromBall(origin, direction, this.stripWidth));
			return { docked: void 0 };
		}
		if (!canDock) {
			this.docked = void 0;
			this.anim += 1;
			this.window.setBounds(collapsedWindowBounds(origin));
			return { docked: void 0 };
		}
		const display = this.displayAt(origin);
		if (this.docked && staysDocked(this.docked.side, origin.x, display.bounds)) {
			this.applyTab(this.docked.side, this.docked.y, display.workArea);
			return { docked: this.docked.side };
		}
		this.docked = void 0;
		this.anim += 1;
		this.window.setBounds(collapsedWindowBounds(origin));
		return { docked: void 0 };
	}
	/**
	* Pointer pressed on the ball. The grab offset comes from the OS cursor and the
	* ball origin the window really has, both in the DIP space `setBounds` uses, so
	* the drag never reads a renderer-side window position.
	*/
	press(cursor) {
		this.stopSlideOff();
		const origin = this.currentBallOrigin();
		this.grab = {
			x: cursor.x - origin.x,
			y: cursor.y - origin.y
		};
		this.dragging = false;
	}
	/** The gesture passed the drag threshold; from here the ball follows the cursor. */
	beginDrag() {
		this.dragging = this.grab !== void 0;
	}
	/**
	* Follow the cursor. Stateless on purpose: the target is always cursor minus grab,
	* so the window moving cannot feed back into the next target.
	*/
	dragTo(cursor, canDock = true) {
		if (!this.dragging || this.grab === void 0) return { docked: this.docked?.side };
		return this.move(cursor.x - this.grab.x, cursor.y - this.grab.y, canDock);
	}
	/**
	* Release. The ball is placed under the cursor, then docked on a side edge or
	* pulled back into the work area. The result is the full layout the page must
	* show, including the panel direction when a running panel re-anchored.
	*/
	async endDrag(cursor, canDock = true) {
		const grab = this.grab;
		const dragging = this.dragging;
		this.grab = void 0;
		this.dragging = false;
		if (grab === void 0 || !dragging) return this.expandState();
		this.move(cursor.x - grab.x, cursor.y - grab.y, canDock);
		return this.clamp(canDock);
	}
	/**
	* Pull a free ball inside the work area, or dock it when it reaches a side edge.
	* The decision uses the origin the drag requested. The window the OS actually
	* applied can sit short of that on a scaled Windows display.
	*/
	async clamp(canDock = true) {
		const bounds = this.window.getBounds();
		const display = this.displayAt(center(bounds));
		if (this.docked) {
			this.applyTab(this.docked.side, this.docked.y, display.workArea);
			return this.expandState();
		}
		if (isCollapsed(bounds) || isPeekBounds(bounds)) {
			const origin = this.placedOrigin ?? this.collapsedBallOrigin();
			if (canDock) {
				const side = dockSideForBallOrigin(origin, display.bounds, this.displayBounds());
				if (side) return this.snap(side, origin.y, display);
			}
			this.window.setBounds(collapsedWindowBounds(clampedBallOrigin(origin, display.workArea)));
			return this.expandState();
		}
		return this.setExpanded(true);
	}
	/** Slide the ball back on screen from a docked tab. */
	async unsnap() {
		if (!this.docked) return { docked: void 0 };
		const display = this.displayAt(center(this.window.getBounds()));
		const start = offScreenBallOrigin(this.docked.side, this.docked.y, display.bounds);
		const end = insideBallOrigin(this.docked.side, this.docked.y, display);
		this.docked = void 0;
		this.window.setBounds(collapsedWindowBounds(start));
		await this.animate(collapsedWindowBounds(end), 300, easeOutCubic);
		return { docked: void 0 };
	}
	/** Stop a slide-off that still draws the ball window; the ball stays free where it is. */
	stopSlideOff() {
		if (this.docked && drawsBall(this.window.getBounds())) {
			this.docked = void 0;
			this.anim += 1;
		}
	}
	currentBallOrigin() {
		const bounds = this.window.getBounds();
		if (this.docked && !drawsBall(bounds)) return insideBallOrigin(this.docked.side, this.docked.y, this.displayAt(center(bounds)));
		// P3 R5: a peek-sized window grew around the ball; the origin captured by
		// applyQuotaPeek is the only correct read-back (it is neither collapsed nor
		// panel-shaped). P3 F8: the capture is undefined until a peek really opens —
		// returning it unconditionally used to pin every collapse to the initial
		// {x:0,y:0}, i.e. collapsedWindowBounds({0,0}) at cold start.
		// P3 F8: the capture is only authoritative while the window really is the
		// peek that grew around it. A drag can leave quotaPeeking set on collapsed
		// bounds; reading the stale capture there would teleport the next expand.
		if (quotaPeeking && peekBallOrigin !== void 0 && isPeekBounds(bounds)) return { ...peekBallOrigin };
		if (isCollapsed(bounds)) return this.collapsedBallOrigin();
		// P3 F8: peek-sized bounds with no peek state are stale, not a ball origin.
		// Never derive the ball from the uninitialised capture (0,0).
		if (isPeekBounds(bounds)) return this.fallbackBallOrigin(bounds);
		return ballOriginFromWindow(bounds, this.direction);
	}
	/**
	* P3 F8: a peek-sized window this process did not open has no captured ball
	* origin. Use the last origin the user dragged to, else the default right-edge
	* centre — any value is a real screen point, unlike the old (0,0) sentinel.
	*/
	fallbackBallOrigin(bounds) {
		const display = this.displayAt(center(bounds));
		if (this.placedOrigin !== void 0) return clampedBallOrigin(this.placedOrigin, display.workArea);
		return defaultFloatingBallOrigin(display.workArea);
	}
	applyTab(side, ballY, workArea) {
		const y = clampBallY(ballY, workArea);
		this.docked = {
			side,
			y
		};
		this.anim += 1;
		this.window.setBounds(dockedTabBounds(side, y, workArea));
	}
	async snap(side, ballY, display) {
		const y = clampBallY(ballY, display.workArea);
		this.docked = {
			side,
			y
		};
		await this.animate(collapsedWindowBounds(offScreenBallOrigin(side, y, display.bounds)), 250, easeInOutCubic);
		if (!this.docked || this.docked.side !== side) return this.expandState();
		this.window.setBounds(dockedTabBounds(side, y, display.workArea));
		return this.expandState();
	}
	/** The layout as the window stands now, in the shape the page applies. */
	expandState() {
		return {
			expanded: !isCollapsed(this.window.getBounds()) && !isPeekBounds(this.window.getBounds()) && this.docked === void 0,
			...this.direction,
			docked: this.docked?.side,
			strip: this.stripWidth
		};
	}
	animate(end, durationMs, ease) {
		const generation = ++this.anim;
		const start = this.window.getBounds();
		if (durationMs <= 0) {
			this.window.setBounds(end);
			return Promise.resolve();
		}
		return new Promise((resolve) => {
			const t0 = Date.now();
			const tick = () => {
				if (generation !== this.anim) {
					resolve();
					return;
				}
				const t = Math.min(1, (Date.now() - t0) / durationMs);
				this.window.setBounds(lerpRect(start, end, ease(t)));
				if (t < 1) {
					setTimeout(tick, 16);
					return;
				}
				resolve();
			};
			setTimeout(tick, 16);
		});
	}
};
function center(bounds) {
	return {
		x: bounds.x + bounds.width / 2,
		y: bounds.y + bounds.height / 2
	};
}
//#endregion
//#region src/model-menu.ts
const CURRENT_MODEL_MARK = "✓ ";
/** Provider headers, model rows, and effort radios. An empty catalog is one disabled row. */
function modelMenuItems(catalog, current, onSelect, labels) {
	const groups = catalog?.groups ?? [];
	if (groups.length === 0) return [{
		label: labels.empty,
		enabled: false
	}];
	const items = [];
	for (const group of groups) {
		items.push({
			label: group.name,
			enabled: false
		});
		for (const model of group.models) items.push(modelItem(group.id, model, current, onSelect, labels.defaultEffort));
	}
	return items;
}
function modelItem(provider, model, current, onSelect, defaultEffortLabel) {
	const selected = current.provider === provider && current.model === model.id;
	const efforts = effortItems(provider, model, current, onSelect, defaultEffortLabel);
	if (efforts === void 0) return {
		label: model.name,
		type: "checkbox",
		checked: selected,
		click: () => {
			onSelect({
				provider,
				model: model.id
			});
		}
	};
	return {
		label: selected ? `${CURRENT_MODEL_MARK}${model.name}` : model.name,
		submenu: efforts
	};
}
function effortItems(provider, model, current, onSelect, defaultEffortLabel) {
	const reasoning = model.reasoning;
	if (reasoning === void 0) return void 0;
	const selected = current.provider === provider && current.model === model.id;
	const effective = selected ? current.reasoningEffort ?? reasoning.defaultEffort : void 0;
	const items = [];
	if (reasoning.defaultEffort === void 0) items.push({
		label: defaultEffortLabel,
		type: "radio",
		checked: selected && current.reasoningEffort === void 0,
		click: () => {
			onSelect({
				provider,
				model: model.id
			});
		}
	});
	for (const effort of reasoning.efforts) items.push({
		label: effort.name,
		type: "radio",
		checked: effective === effort.id,
		click: () => {
			onSelect({
				provider,
				model: model.id,
				reasoningEffort: effort.id
			});
		}
	});
	return items.length === 0 ? void 0 : items;
}
//#endregion
//#region src/menu.ts
/** Right-click menu for the ball. Model rows come from the host catalog. */
/** Labels and actions for the ball menu. The selection checkbox writes the preference; the host starts and stops the monitor. */
function contextMenuTemplate(state, zh, actions) {
	const labels = {
		empty: zh ? "没有可用的模型。" : "No models available.",
		defaultEffort: zh ? "默认" : "Default"
	};
	return [
		{
			label: zh ? "打开主窗口" : "Open Main Window",
			enabled: state.openMain,
			click: () => {
				actions.openMain();
			}
		},
		{
			label: zh ? "打开悬浮球设置" : "Open floating-ball settings",
			enabled: state.openMain,
			click: () => {
				actions.openSettings();
			}
		},
		{
			label: zh ? "悬浮球 Agent 模型" : "Floating-ball Agent model",
			submenu: modelMenuItems(state.catalog, state.overlay, actions.setOverlay, labels)
		},
		{
			label: zh ? "后台 Agent 模型" : "Background Agent model",
			submenu: modelMenuItems(state.catalog, state.background, actions.setBackground, labels)
		},
		{
			label: zh ? "划词工具栏" : "Selection toolbar",
			type: "checkbox",
			checked: state.selectionEnabled,
			click: (item) => {
				actions.setSelection(item.checked);
			}
		},
		{
			label: zh ? "小卫星球" : "Lasso ball",
			type: "checkbox",
			checked: state.lassoEnabled,
			click: (item) => {
				actions.setLasso(item.checked);
			}
		},
		{
			label: zh ? "千分比坐标" : "Millifraction coordinates",
			type: "checkbox",
			checked: state.millifractionEnabled,
			click: (item) => {
				actions.setMillifraction(item.checked);
			}
		},
		...typeof state.update === "string" && state.update !== "" ? [{
			label: zh ? `更新到 ${state.update}` : `Update to ${state.update}`,
			click: () => {
				actions.update();
			}
		}] : [],
		{ type: "separator" },
		{
			label: zh ? "停用悬浮球" : "Disable floating ball",
			click: () => {
				actions.disable();
			}
		}
	];
}
/**
* Fire a cloak ack. Input begin waits {@link OVERLAY_GUARD_INPUT_APPLY_MS} after
* click-through was applied — the ack arriving is the host's signal that posted
* HID events may start. Every other transition acks immediately.
*/
function scheduleCloakAck(ack, mode, action) {
	if (mode !== "input" || action !== "begin") {
		ack();
		return;
	}
	setTimeout(ack, 80).unref();
}
/**
* Create the cloak. `clickThroughWindow` is the ball: it receives
* `setIgnoreMouseEvents`/`blur` on input-count crossings, chrome windows do not.
*/
function createAgentCloak(entries, clickThroughWindow) {
	const counts = {
		capture: 0,
		input: 0
	};
	let clickThrough = false;
	function sync() {
		const active = counts.capture > 0 || counts.input > 0;
		for (const entry of entries) {
			const window = entry.window();
			if (window === void 0 || window.isDestroyed()) continue;
			window.setContentProtection(active || entry.resting);
		}
		const next = counts.input > 0;
		if (next === clickThrough) return;
		clickThrough = next;
		const ball = clickThroughWindow?.();
		if (ball === void 0 || ball.isDestroyed()) return;
		if (next) {
			ball.setIgnoreMouseEvents(true, { forward: false });
			ball.blur();
			return;
		}
		ball.setIgnoreMouseEvents(false);
	}
	return {
		begin(mode) {
			counts[mode] += 1;
			sync();
		},
		end(mode) {
			counts[mode] = Math.max(0, counts[mode] - 1);
			sync();
		},
		reset() {
			counts.capture = 0;
			counts.input = 0;
			sync();
		}
	};
}
//#endregion
//#region src/lasso-geometry.ts
const MIN_NEAR_CLOSE_POINTS = 8;
function distance(a, b) {
	return Math.hypot(a.x - b.x, a.y - b.y);
}
function simplifyStroke(points, minStepPx = 2) {
	if (points.length === 0) return [];
	const step = Math.max(0, minStepPx);
	const out = [{
		x: points[0].x,
		y: points[0].y
	}];
	for (const point of points.slice(1)) {
		const last = out[out.length - 1];
		if (Math.hypot(point.x - last.x, point.y - last.y) >= step) out.push({
			x: point.x,
			y: point.y
		});
	}
	const lastRaw = points[points.length - 1];
	const lastOut = out[out.length - 1];
	if (points.length >= 2 && (lastOut.x !== lastRaw.x || lastOut.y !== lastRaw.y)) out.push({
		x: lastRaw.x,
		y: lastRaw.y
	});
	return out;
}
/**
* Proper intersection of two segments.
* @returns the hit point and the parameter along each segment, or undefined.
*/
function segmentIntersection(a1, a2, b1, b2) {
	const denominator = (a1.x - a2.x) * (b1.y - b2.y) - (a1.y - a2.y) * (b1.x - b2.x);
	if (Math.abs(denominator) < 1e-12) return void 0;
	const t = ((a1.x - b1.x) * (b1.y - b2.y) - (a1.y - b1.y) * (b1.x - b2.x)) / denominator;
	const u = ((a1.x - b1.x) * (a1.y - a2.y) - (a1.y - b1.y) * (a1.x - a2.x)) / denominator;
	if (t < 0 || t > 1 || u < 0 || u > 1) return void 0;
	if (Math.min(t, 1 - t, u, 1 - u) < 1e-4) return void 0;
	return {
		point: {
			x: a1.x + t * (a2.x - a1.x),
			y: a1.y + t * (a2.y - a1.y)
		},
		t,
		u
	};
}
function polygonArea(points) {
	if (points.length < 3) return 0;
	let total = 0;
	for (let i = 0; i < points.length; i += 1) {
		const a = points[i];
		const b = points[(i + 1) % points.length];
		total += a.x * b.y - b.x * a.y;
	}
	return Math.abs(total) / 2;
}
function boundsOf(points) {
	if (points.length === 0) return {
		x: 0,
		y: 0,
		width: 1,
		height: 1
	};
	let minX = points[0].x;
	let maxX = points[0].x;
	let minY = points[0].y;
	let maxY = points[0].y;
	for (const point of points.slice(1)) {
		minX = Math.min(minX, point.x);
		maxX = Math.max(maxX, point.x);
		minY = Math.min(minY, point.y);
		maxY = Math.max(maxY, point.y);
	}
	return {
		x: minX,
		y: minY,
		width: Math.max(1, maxX - minX),
		height: Math.max(1, maxY - minY)
	};
}
function pathLength(points) {
	let total = 0;
	for (let i = 1; i < points.length; i += 1) total += distance(points[i - 1], points[i]);
	return total;
}
function loopFromIntersection(points, i, j, hit) {
	const loop = [hit];
	for (let index = i + 1; index <= j; index += 1) loop.push(points[index]);
	loop.push(hit);
	return loop;
}
function largestSelfIntersection(points, minAreaPx2) {
	if (points.length < 4) return void 0;
	let best;
	for (let i = 0; i < points.length - 1; i += 1) for (let j = i + 2; j < points.length - 1; j += 1) {
		const hit = segmentIntersection(points[i], points[i + 1], points[j], points[j + 1]);
		if (hit === void 0) continue;
		const loop = loopFromIntersection(points, i, j, hit.point);
		const body = loop.length > 1 ? loop.slice(0, -1) : loop;
		const area = polygonArea(body);
		if (area < minAreaPx2) continue;
		if (best === void 0 || area > best.area) best = {
			bounds: boundsOf(body),
			area
		};
	}
	return best;
}
function nearClosedStroke(points, minAreaPx2, minPx, maxPx, frac) {
	if (points.length < MIN_NEAR_CLOSE_POINTS) return void 0;
	const length = pathLength(points);
	if (length <= 0) return void 0;
	const floor = Math.max(0, minPx);
	const closeMax = Math.min(Math.max(floor, maxPx), Math.max(floor, Math.max(0, frac) * length));
	if (distance(points[0], points[points.length - 1]) > closeMax) return void 0;
	const area = polygonArea(points);
	if (area < minAreaPx2) return void 0;
	return {
		bounds: boundsOf(points),
		area
	};
}
/**
* Find the region a freehand stroke encloses.
* @param points - global screen points captured during the drag.
* @param options - area and near-close thresholds.
* @returns the largest qualifying loop's bounds, or undefined when the stroke does not close.
*/
function findLargestClosedRegion(points, options = {}) {
	const simplified = simplifyStroke(points, options.minStepPx ?? 2);
	if (simplified.length < 4) return void 0;
	const minArea = options.minAreaPx2 ?? 4e3;
	const selfIntersection = largestSelfIntersection(simplified, minArea);
	if (selfIntersection !== void 0) return selfIntersection;
	return nearClosedStroke(simplified, minArea, options.endpointCloseMinPx ?? 40, options.endpointCloseMaxPx ?? 120, options.endpointCloseFrac ?? .08);
}
//#endregion
//#region src/lasso.ts
/**
* Lasso overlays: the blue trail while the user draws, the adjustable confirm
* frame that follows, and the screenshot preview opened from the transcript.
* The satellite handle itself lives in the ball page so it cannot drift from
* the ball.
*/
const ESC = "Escape";
const TRAIL_FADE_MS = 260;
const ACTION_TIMEOUT_MS = 2e4;
async function attachLasso(deps) {
	const preload = fileURLToPath(new URL("../lasso-preload.cjs", import.meta.url));
	const trail = openTrail(preload);
	const confirm = openConfirmWindow(preload);
	const preview = openPreviewWindow(preload);
	let display = {
		x: 0,
		y: 0,
		width: 1,
		height: 1,
		scale: 1
	};
	let points = [];
	let active = false;
	let flowActive = false;
	let strokeId = 0;
	let confirmOpen = false;
	let actionPending = false;
	let actionTimer;
	let locale = "zh";
	let dark = false;
	let satellite = {
		skin: "classic",
		length: 26,
		avatarSrc: ""
	};
	let fadeTimer;
	await Promise.all([
		trail.loadFile(fileURLToPath(new URL("../assets/lasso-trail.html", import.meta.url))),
		confirm.loadFile(fileURLToPath(new URL("../assets/lasso-confirm.html", import.meta.url))),
		preview.loadFile(fileURLToPath(new URL("../assets/image-preview.html", import.meta.url)))
	]);
	function sendTrail(channel, payload) {
		if (!trail.isDestroyed()) trail.webContents.send(channel, payload);
	}
	function sendConfirm(channel, payload) {
		if (!confirm.isDestroyed()) confirm.webContents.send(channel, payload);
	}
	function sendPreview(channel, payload) {
		if (!preview.isDestroyed()) preview.webContents.send(channel, payload);
	}
	function setDisplayBounds(window, next) {
		if (window.isDestroyed()) return;
		window.setBounds({
			x: next.x,
			y: next.y,
			width: next.width,
			height: next.height
		});
	}
	function raise(window, level = "screen-saver") {
		if (window.isDestroyed()) return;
		window.setAlwaysOnTop(true, level);
		if (process.platform === "darwin") window.setVisibleOnAllWorkspaces(true, {
			visibleOnFullScreen: true,
			skipTransformProcessType: true
		});
		window.showInactive();
	}
	function endAction() {
		if (actionTimer !== void 0) {
			clearTimeout(actionTimer);
			actionTimer = void 0;
		}
		actionPending = false;
	}
	function hideConfirm() {
		if (!confirm.isDestroyed()) confirm.hide();
		if (confirmOpen) {
			confirmOpen = false;
			try {
				globalShortcut.unregister(ESC);
			} catch {}
		}
		endAction();
	}
	function setFlowActive(next) {
		if (flowActive === next) return;
		flowActive = next;
		deps.write({
			type: "lasso-active",
			active: next
		});
	}
	function finishBallPage() {
		setFlowActive(false);
		deps.sendToBall("orb:lasso-done");
	}
	function clearTrail() {
		if (fadeTimer !== void 0) {
			clearTimeout(fadeTimer);
			fadeTimer = void 0;
		}
		active = false;
		points = [];
		if (!trail.isDestroyed()) trail.hide();
	}
	function cancel() {
		if (actionPending) return;
		clearTrail();
		hideConfirm();
		finishBallPage();
	}
	function start(point, nextDisplay) {
		if (active) return;
		if (fadeTimer !== void 0) {
			clearTimeout(fadeTimer);
			fadeTimer = void 0;
		}
		strokeId += 1;
		setFlowActive(true);
		active = true;
		points = [{
			x: point.x,
			y: point.y
		}];
		display = nextDisplay;
		setDisplayBounds(trail, nextDisplay);
		raise(trail);
		sendTrail("lasso-trail-show", {
			point,
			display: nextDisplay,
			dark,
			locale,
			ball: satellite
		});
	}
	function addPoint(point) {
		if (!active) return;
		const last = points[points.length - 1];
		if (last !== void 0 && Math.hypot(point.x - last.x, point.y - last.y) < 2) return;
		points.push({
			x: point.x,
			y: point.y
		});
		sendTrail("lasso-trail-point", point);
	}
	function end() {
		if (!active) return;
		const region = findLargestClosedRegion(points, { minAreaPx2: 4e3 });
		const done = points;
		points = [];
		active = false;
		if (region === void 0) {
			const stroke = strokeId;
			sendTrail("lasso-trail-reject", done);
			fadeTimer = setTimeout(() => {
				fadeTimer = void 0;
				if (!trail.isDestroyed()) trail.hide();
				if (strokeId !== stroke) return;
				setFlowActive(false);
				deps.sendToBall("orb:lasso-reject");
			}, TRAIL_FADE_MS);
			return;
		}
		sendTrail("lasso-trail-fade", done);
		fadeTimer = setTimeout(() => {
			fadeTimer = void 0;
			if (!trail.isDestroyed()) trail.hide();
		}, TRAIL_FADE_MS);
		showConfirm(region.bounds);
	}
	function showConfirm(rect) {
		if (confirmOpen) hideConfirm();
		confirmOpen = true;
		endAction();
		setDisplayBounds(confirm, display);
		raise(confirm);
		sendConfirm("lasso-confirm-show", {
			rect,
			display,
			dark,
			locale
		});
		try {
			globalShortcut.register(ESC, () => {
				cancel();
			});
		} catch {}
	}
	function showPreview(payload) {
		if (preview.isDestroyed()) return;
		const target = display.width > 1 ? display : {
			...screen.getPrimaryDisplay().bounds,
			scale: screen.getPrimaryDisplay().scaleFactor
		};
		setDisplayBounds(preview, target);
		preview.setAlwaysOnTop(true, "screen-saver");
		if (process.platform === "darwin") preview.setVisibleOnAllWorkspaces(true, {
			visibleOnFullScreen: true,
			skipTransformProcessType: true
		});
		preview.show();
		preview.focus();
		const source = typeof payload === "object" && payload !== null ? payload.src : void 0;
		sendPreview("lasso-preview-image", {
			src: typeof source === "string" ? source : "",
			locale
		});
	}
	const onAction = (event, payload) => {
		if (confirm.isDestroyed() || event.sender !== confirm.webContents) return;
		if (actionPending) return;
		if (typeof payload !== "object" || payload === null) return;
		const record = payload;
		if (record.action !== "send" && record.action !== "translate" && record.action !== "copy") return;
		const rect = readRect$1(record.rect);
		const target = readDisplay(record.display) ?? display;
		if (rect === void 0) return;
		actionPending = true;
		const physical = process.platform === "win32" ? readRect$1(screen.dipToScreenRect?.(null, rect) ?? rect) ?? rect : rect;
		const scaledDisplay = process.platform === "win32" ? screen.dipToScreenRect?.(null, target) : void 0;
		const physicalDisplay = scaledDisplay === void 0 ? target : {
			...scaledDisplay,
			scale: target.scale
		};
		deps.write({
			type: "lasso-action",
			action: record.action,
			rect,
			physicalRect: physical,
			display: target,
			physicalDisplay
		});
		if (actionTimer !== void 0) clearTimeout(actionTimer);
		actionTimer = setTimeout(() => {
			actionTimer = void 0;
			actionPending = false;
			sendConfirm("lasso-confirm-result", {
				action: record.action,
				ok: false,
				message: locale === "zh" ? "操作超时，请重试" : "The action timed out. Try again."
			});
		}, ACTION_TIMEOUT_MS);
	};
	const onCancel = (event) => {
		if (confirm.isDestroyed() || event.sender !== confirm.webContents) return;
		cancel();
	};
	const onPreviewClose = (event) => {
		if (preview.isDestroyed() || event.sender !== preview.webContents) return;
		preview.hide();
	};
	ipcMain.on("lasso:action", onAction);
	ipcMain.on("lasso:cancel", onCancel);
	ipcMain.on("lasso:preview-close", onPreviewClose);
	return {
		appearance(payload) {
			dark = payload.dark;
			locale = payload.locale;
			if (payload.satellite !== void 0) satellite = payload.satellite;
			sendConfirm("lasso-appearance", payload);
			sendTrail("lasso-appearance", payload);
			sendPreview("lasso-appearance", payload);
		},
		deliver(message) {
			if (typeof message !== "object" || message === null) return false;
			const record = message;
			if (record.type === "lasso-result") {
				if ((record.action === "send" || record.action === "translate") && record.ok === true) {
					endAction();
					hideConfirm();
					finishBallPage();
					return true;
				}
				endAction();
				sendConfirm("lasso-confirm-result", record);
				return true;
			}
			if (record.type === "lasso-attach") {
				deps.sendToBall("orb:lasso-attach", record);
				return true;
			}
			if (record.type === "lasso-preview") {
				showPreview(record);
				return true;
			}
			return false;
		},
		chromeWindows() {
			return [trail, preview];
		},
		cloakWindows() {
			return [{ window: () => trail }, { window: () => preview }];
		},
		start,
		addPoint,
		end,
		cancel,
		close() {
			cancel();
			ipcMain.removeListener("lasso:action", onAction);
			ipcMain.removeListener("lasso:cancel", onCancel);
			ipcMain.removeListener("lasso:preview-close", onPreviewClose);
			if (!trail.isDestroyed()) trail.destroy();
			if (!confirm.isDestroyed()) confirm.destroy();
			if (!preview.isDestroyed()) preview.destroy();
		}
	};
	function openTrail(preloadPath) {
		const created = new BrowserWindow({
			width: 32,
			height: 32,
			frame: false,
			transparent: true,
			alwaysOnTop: true,
			resizable: false,
			movable: false,
			minimizable: false,
			maximizable: false,
			fullscreenable: false,
			skipTaskbar: true,
			focusable: false,
			show: false,
			hasShadow: false,
			backgroundColor: "#00000000",
			roundedCorners: false,
			...process.platform === "darwin" ? { type: "panel" } : {},
			webPreferences: {
				preload: preloadPath,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true
			}
		});
		created.setIgnoreMouseEvents(true, { forward: true });
		denyWindowPermissions(created);
		created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		created.webContents.on("will-navigate", (event) => {
			event.preventDefault();
		});
		return created;
	}
	function openConfirmWindow(preloadPath) {
		return overlayWindow(preloadPath, false);
	}
	function openPreviewWindow(preloadPath) {
		return overlayWindow(preloadPath, true);
	}
	function overlayWindow(preloadPath, focusable) {
		const created = new BrowserWindow({
			width: 32,
			height: 32,
			frame: false,
			transparent: true,
			alwaysOnTop: true,
			resizable: false,
			movable: false,
			minimizable: false,
			maximizable: false,
			fullscreenable: false,
			skipTaskbar: true,
			focusable,
			show: false,
			hasShadow: false,
			backgroundColor: "#00000000",
			roundedCorners: false,
			...process.platform === "darwin" ? { type: "panel" } : {},
			webPreferences: {
				preload: preloadPath,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true
			}
		});
		denyWindowPermissions(created);
		created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		created.webContents.on("will-navigate", (event) => {
			event.preventDefault();
		});
		return created;
	}
}
function readRect$1(value) {
	if (typeof value !== "object" || value === null) return void 0;
	const record = value;
	if (typeof record.x !== "number" || typeof record.y !== "number" || typeof record.width !== "number" || typeof record.height !== "number") return;
	if (![
		record.x,
		record.y,
		record.width,
		record.height
	].every(Number.isFinite)) return void 0;
	if (record.width < 1 || record.height < 1) return void 0;
	return {
		x: record.x,
		y: record.y,
		width: record.width,
		height: record.height
	};
}
function readDisplay(value) {
	const rect = readRect$1(value);
	if (rect === void 0 || typeof value !== "object" || value === null) return void 0;
	const scale = value.scale;
	if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) return void 0;
	return {
		...rect,
		scale
	};
}
//#endregion
//#region src/overlay-geometry.ts
/** Toolbar and observation-frame placement. No Electron import, so tests can run the same math. */
const SELECTION_TOOLBAR_SIZE = {
	width: 280,
	height: 46
};
function clamp(value, min, max) {
	return Math.min(Math.max(value, min), Math.max(min, max));
}
/** Toolbar sits clear of the selection rectangle and stays inside the work area. */
function selectionToolbarBounds(anchor, size = SELECTION_TOOLBAR_SIZE, workArea) {
	const gap = 8;
	const height = Math.max(1, Math.round(size.height));
	const width = Math.max(1, Math.round(size.width));
	const left = anchor.x;
	const top = anchor.y;
	const right = anchor.x + Math.max(0, anchor.width ?? 0);
	const bottom = anchor.y + Math.max(0, anchor.height ?? 0);
	const centre = (left + right) / 2;
	const below = bottom + gap;
	const above = top - gap - height;
	const fitsBelow = below + height <= workArea.y + workArea.height;
	const fitsAbove = above >= workArea.y;
	const y = fitsBelow ? below : fitsAbove ? above : clamp(below, workArea.y, workArea.y + workArea.height - height);
	return {
		x: clamp(centre - width / 2, workArea.x, workArea.x + workArea.width - width),
		y,
		width,
		height
	};
}
function selectionToolbarMenuLayout(barOrigin, contentSize, workArea, barBelowSelection = false) {
	const menuW = Math.max(1, Math.round(contentSize.width));
	const menuH = Math.max(1, Math.round(contentSize.height));
	const barHeight = SELECTION_TOOLBAR_SIZE.height;
	const barWidth = SELECTION_TOOLBAR_SIZE.width;
	const workBottom = workArea.y + workArea.height;
	const workRight = workArea.x + workArea.width;
	const stackedW = Math.max(barWidth, menuW);
	const x = clamp(barOrigin.x, workArea.x, workRight - stackedW);
	const menuLeftStacked = clamp((stackedW - menuW) / 2, 0, Math.max(0, stackedW - menuW));
	if (barOrigin.y + barHeight + menuH <= workBottom) {
		const y = clamp(barOrigin.y, workArea.y, workBottom - (barHeight + menuH));
		return {
			window: {
				x,
				y,
				width: stackedW,
				height: barHeight + menuH
			},
			bar: {
				left: clamp(barOrigin.x - x, 0, stackedW - barWidth),
				top: barOrigin.y - y
			},
			menu: {
				left: menuLeftStacked,
				top: barHeight
			},
			side: "below"
		};
	}
	if (!barBelowSelection && barOrigin.y + barHeight - menuH >= workArea.y) {
		const y = clamp(barOrigin.y + barHeight - menuH, workArea.y, workBottom - (menuH + barHeight));
		return {
			window: {
				x,
				y,
				width: stackedW,
				height: barHeight + menuH
			},
			bar: {
				left: clamp(barOrigin.x - x, 0, stackedW - barWidth),
				top: barOrigin.y - y
			},
			menu: {
				left: menuLeftStacked,
				top: 0
			},
			side: "above"
		};
	}
	const rightRoom = workRight - (barOrigin.x + barWidth);
	const leftRoom = barOrigin.x - workArea.x;
	const goRight = rightRoom >= menuW || rightRoom >= leftRoom;
	const windowW = barWidth + Math.min(menuW, Math.max(menuW, goRight ? rightRoom : leftRoom));
	const windowX = goRight ? barOrigin.x : Math.max(workArea.x, barOrigin.x + barWidth - windowW);
	const windowH = Math.max(menuH, barHeight);
	const windowY = Math.max(workArea.y, Math.min(barOrigin.y + barHeight - windowH, workBottom - windowH));
	const barLeft = barOrigin.x - windowX;
	return {
		window: {
			x: windowX,
			y: windowY,
			width: windowW,
			height: windowH
		},
		bar: {
			left: clamp(barLeft, 0, Math.max(0, windowW - barWidth)),
			top: barOrigin.y - windowY
		},
		menu: goRight ? {
			left: barLeft + barWidth,
			top: 0
		} : {
			left: 0,
			top: 0
		},
		side: goRight ? "right" : "left"
	};
}
function intersectRects(area, clip) {
	const x = Math.max(area.x, clip.x);
	const y = Math.max(area.y, clip.y);
	const right = Math.min(area.x + area.width, clip.x + clip.width);
	const bottom = Math.min(area.y + area.height, clip.y + clip.height);
	const width = right - x;
	const height = bottom - y;
	if (width >= 1 && height >= 1) return {
		x,
		y,
		width,
		height
	};
	return {
		x: clamp(area.x, clip.x, clip.x + clip.width - 1),
		y: clamp(area.y, clip.y, clip.y + clip.height - 1),
		width: 1,
		height: 1
	};
}
function edgePadding(inset) {
	return {
		glow: Math.max(0, Math.max(0, Math.round(inset)) - 8),
		stroke: 8
	};
}
/** Body glow and frame stroke that keep the inner hole on the observation rectangle. */
function observationFramePadding(region, bounds) {
	const left = edgePadding(region.x - bounds.x);
	const top = edgePadding(region.y - bounds.y);
	const right = edgePadding(bounds.x + bounds.width - (region.x + region.width));
	const bottom = edgePadding(bounds.y + bounds.height - (region.y + region.height));
	return {
		glow: {
			top: top.glow,
			right: right.glow,
			bottom: bottom.glow,
			left: left.glow
		},
		stroke: {
			top: top.stroke,
			right: right.stroke,
			bottom: bottom.stroke,
			left: left.stroke
		}
	};
}
/** Inflate the observation rectangle by the stroke and glow, then clip to the work area. */
function observationFramePlacement(region, workArea) {
	const bounds = intersectRects({
		x: Math.round(region.x - 36),
		y: Math.round(region.y - 36),
		width: Math.max(1, Math.round(region.width + 72)),
		height: Math.max(1, Math.round(region.height + 72))
	}, workArea);
	const padding = observationFramePadding(region, bounds);
	return {
		bounds,
		glow: padding.glow,
		stroke: padding.stroke
	};
}
function observationFrameCssScript(glow, stroke) {
	return `(() => { const root = document.documentElement.style; ${[
		["--glow-top", glow.top],
		["--glow-right", glow.right],
		["--glow-bottom", glow.bottom],
		["--glow-left", glow.left],
		["--stroke-top", stroke.top],
		["--stroke-right", stroke.right],
		["--stroke-bottom", stroke.bottom],
		["--stroke-left", stroke.left]
	].map(([name, value]) => `root.setProperty(${JSON.stringify(name)}, ${JSON.stringify(`${String(value)}px`)});`).join("")} })()`;
}
function pointInRect(point, bounds) {
	return point.x >= bounds.x && point.y >= bounds.y && point.x < bounds.x + bounds.width && point.y < bounds.y + bounds.height;
}
//#endregion
//#region src/overlays.ts
/**
* Selection toolbar and observation frame.
* Agent chrome rests captureable; the refcounted cloak below lifts it out of
* captures while a Computer Use capture or HID interval is active.
*/
function denyWindowPermissions(created) {
	created.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => {
		callback(false);
	});
}
async function attachOverlays(deps) {
	const toolbar = openToolbar(fileURLToPath(new URL("../selection-preload.cjs", import.meta.url)));
	const frame = openFrame();
	const lasso = await attachLasso({
		write: deps.write,
		sendToBall: (channel, payload) => {
			const ball = deps.ball();
			if (ball && !ball.isDestroyed()) ball.webContents.send(channel, payload);
		}
	});
	let barOrigin = {
		x: 0,
		y: 0
	};
	/** Whether the bar was placed under the selection (as opposed to flipped above it). */
	let barBelowSelection = true;
	let language = "zh";
	toolbar.webContents.on("did-finish-load", () => {
		toolbar.webContents.send("orb:selection-state", { language });
	});
	ipcMain.handle("orb:selection-size", (event, size) => {
		if (!fromToolbar(event, toolbar) || !isSize(size) || toolbar.isDestroyed()) return {};
		const work = workAreaOf(barOrigin);
		const layout = selectionToolbarMenuLayout(barOrigin, size, work, barBelowSelection);
		toolbar.setBounds(layout.window);
		return layout;
	});
	ipcMain.on("orb:selection-action", (event, payload) => {
		if (!fromToolbar(event, toolbar)) return;
		if (typeof payload !== "object" || payload === null) return;
		const record = payload;
		if (record.action !== "search" && record.action !== "translate" && record.action !== "send" && record.action !== "language") return;
		deps.write({
			type: "selection-action",
			action: record.action,
			...record.language === "zh" || record.language === "en" ? { language: record.language } : {}
		});
	});
	await Promise.all([toolbar.loadFile(fileURLToPath(new URL("../assets/selection-toolbar.html", import.meta.url))), frame.loadFile(fileURLToPath(new URL("../assets/observation-frame.html", import.meta.url)))]);
	function ack(id) {
		if (typeof id === "string") deps.write({
			type: "overlay-ack",
			id
		});
	}
	function hideToolbar() {
		if (!toolbar.isDestroyed() && toolbar.isVisible()) toolbar.hide();
	}
	/**
	* The refcounted cloak from ./cloak.ts. Chrome windows rest captureable; each
	* `overlay-capture`/`overlay-input` interval lifts them out of screen captures,
	* and the observation frame keeps its Windows resting protection (it stays
	* visible around the observed region between captures).
	*/
	const cloak = createAgentCloak([
		{
			window: () => deps.ball(),
			resting: false
		},
		{
			window: () => toolbar,
			resting: false
		},
		{
			window: () => frame,
			resting: process.platform === "win32"
		},
		...lasso.cloakWindows().map((entry) => ({
			window: entry.window,
			resting: false
		}))
	], () => deps.ball());
	function raiseChrome() {
		if (!frame.isDestroyed()) frame.setAlwaysOnTop(true, "floating");
		if (!toolbar.isDestroyed()) toolbar.setAlwaysOnTop(true, "screen-saver");
		const ball = deps.ball();
		if (ball && !ball.isDestroyed()) ball.setAlwaysOnTop(true, "screen-saver");
	}
	return {
		/** Mirror the ball's theme and UI language onto the selection toolbar and lasso chrome. */
		appearance(payload) {
			if (!toolbar.isDestroyed()) toolbar.webContents.send("orb:appearance", payload);
			lasso.appearance(payload);
		},
		chromeWindows() {
			return [
				toolbar,
				frame,
				...lasso.chromeWindows()
			];
		},
		lassoStart(point, target) {
			lasso.start(point, target);
		},
		lassoPoint(point) {
			lasso.addPoint(point);
		},
		lassoEnd() {
			lasso.end();
		},
		lassoCancel() {
			lasso.cancel();
		},
		deliver(message) {
			if (typeof message !== "object" || message === null) return false;
			if (lasso.deliver(message)) return true;
			const record = message;
			if (record.type === "selection") {
				if (typeof record.x !== "number" || typeof record.y !== "number") return true;
				language = record.language === "en" ? "en" : "zh";
				const rect = readRect(record.bounds);
				const anchor = rect === void 0 ? {
					x: record.x,
					y: record.y
				} : {
					x: rect.x,
					y: rect.y,
					width: rect.width,
					height: rect.height
				};
				const work = workAreaOf({
					x: record.x,
					y: record.y
				});
				const bounds = selectionToolbarBounds(anchor, SELECTION_TOOLBAR_SIZE, work);
				barOrigin = {
					x: bounds.x,
					y: bounds.y
				};
				barBelowSelection = rect === void 0 ? bounds.y >= record.y : bounds.y >= rect.y + rect.height;
				if (!toolbar.isDestroyed()) {
					toolbar.setBounds(bounds);
					toolbar.showInactive();
					toolbar.webContents.send("orb:selection-state", { language });
					raiseChrome();
				}
				return true;
			}
			if (record.type === "selection-hide") {
				hideToolbar();
				return true;
			}
			if (record.type === "selection-pointer") {
				if (typeof record.x !== "number" || typeof record.y !== "number") return true;
				if (toolbar.isDestroyed() || !toolbar.isVisible() || !pointInRect({
					x: record.x,
					y: record.y
				}, toolbar.getBounds())) hideToolbar();
				return true;
			}
			if (record.type === "selection-language") {
				language = record.language === "en" ? "en" : "zh";
				if (!toolbar.isDestroyed()) toolbar.webContents.send("orb:selection-state", { language });
				return true;
			}
			if (record.type === "selection-attach") {
				const ball = deps.ball();
				if (ball && !ball.isDestroyed() && typeof record.text === "string") {
					ball.webContents.send("orb:attach", record.text);
					ball.showInactive();
				}
				hideToolbar();
				return true;
			}
			if (record.type === "overlay-capture") {
				if (record.active === false) cloak.end("capture");
				else cloak.begin("capture");
				ack(record.id);
				return true;
			}
			if (record.type === "overlay-input") {
				const begin = record.active === true;
				if (begin) hideToolbar();
				if (begin) cloak.begin("input");
				else cloak.end("input");
				scheduleCloakAck(() => ack(record.id), "input", begin ? "begin" : "end");
				return true;
			}
			if (record.type === "observation-frame") {
				showFrame(frame, record.bounds);
				raiseChrome();
				ack(record.id);
				return true;
			}
			return false;
		}
	};
}
function showFrame(frame, bounds) {
	if (frame.isDestroyed()) return;
	const region = readRect(bounds);
	if (region === void 0) {
		frame.hide();
		return;
	}
	const dip = toDip(region);
	const placement = observationFramePlacement(dip, workAreaOf({
		x: dip.x + dip.width / 2,
		y: dip.y + dip.height / 2
	}));
	frame.setBounds(placement.bounds);
	frame.webContents.executeJavaScript(observationFrameCssScript(placement.glow, placement.stroke)).catch(() => {});
	frame.showInactive();
}
function toDip(region) {
	if (process.platform !== "win32") return region;
	const dip = screen.screenToDipRect(null, {
		x: Math.round(region.x),
		y: Math.round(region.y),
		width: Math.round(region.width),
		height: Math.round(region.height)
	});
	return {
		x: dip.x,
		y: dip.y,
		width: dip.width,
		height: dip.height
	};
}
function workAreaOf(point) {
	const area = screen.getDisplayNearestPoint({
		x: Math.round(point.x),
		y: Math.round(point.y)
	}).workArea;
	return {
		x: area.x,
		y: area.y,
		width: area.width,
		height: area.height
	};
}
function readRect(value) {
	if (typeof value !== "object" || value === null) return void 0;
	const record = value;
	if (typeof record.x !== "number" || typeof record.y !== "number" || typeof record.width !== "number" || typeof record.height !== "number") return;
	if (![
		record.x,
		record.y,
		record.width,
		record.height
	].every(Number.isFinite)) return void 0;
	if (record.width < 1 || record.height < 1) return void 0;
	return {
		x: record.x,
		y: record.y,
		width: record.width,
		height: record.height
	};
}
function fromToolbar(event, toolbar) {
	if (toolbar.isDestroyed()) return false;
	return event.sender === toolbar.webContents;
}
function isSize(value) {
	if (typeof value !== "object" || value === null) return false;
	const size = value;
	return typeof size.width === "number" && typeof size.height === "number" && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0 && size.width < 2e3 && size.height < 2e3;
}
function openToolbar(preload) {
	const created = new BrowserWindow({
		width: SELECTION_TOOLBAR_SIZE.width,
		height: SELECTION_TOOLBAR_SIZE.height,
		frame: false,
		transparent: true,
		alwaysOnTop: true,
		resizable: false,
		movable: false,
		minimizable: false,
		maximizable: false,
		fullscreenable: false,
		skipTaskbar: true,
		focusable: false,
		show: false,
		hasShadow: true,
		backgroundColor: "#00000000",
		roundedCorners: false,
		...process.platform === "darwin" ? { type: "panel" } : {},
		webPreferences: {
			preload,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true
		}
	});
	protect(created, "screen-saver");
	denyWindowPermissions(created);
	return created;
}
function openFrame() {
	const created = new BrowserWindow({
		width: 32,
		height: 32,
		frame: false,
		transparent: true,
		alwaysOnTop: true,
		resizable: false,
		movable: false,
		minimizable: false,
		maximizable: false,
		fullscreenable: false,
		skipTaskbar: true,
		focusable: false,
		show: false,
		hasShadow: false,
		backgroundColor: "#00000000",
		roundedCorners: false,
		...process.platform === "darwin" ? { type: "panel" } : {},
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true
		}
	});
	protect(created, "floating");
	if (process.platform === "win32") created.setContentProtection(true);
	denyWindowPermissions(created);
	created.setIgnoreMouseEvents(true, { forward: true });
	return created;
}
function protect(created, level) {
	created.setAlwaysOnTop(true, level);
	if (process.platform === "darwin") created.setVisibleOnAllWorkspaces(true, {
		visibleOnFullScreen: true,
		skipTransformProcessType: true
	});
	created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	created.webContents.on("will-navigate", (event) => {
		event.preventDefault();
	});
}
//#endregion
//#region src/main.ts
/**
* Floating ball window. The official dsh process owns the session; this process only draws and forwards one socket.
*/
const socketAddress = process.env.DSH_ORB_SOCKET ?? "";
const token = process.env.DSH_ORB_TOKEN ?? "";
const webPort = process.env.DSH_ORB_WEB_PORT ?? "";
const LASSO_SKINS = [
	"classic",
	"glass",
	"theme",
	"avatar"
];
const LASSO_POSITIONS = [
	"top-left",
	"top",
	"top-right",
	"left",
	"right",
	"bottom-left",
	"bottom",
	"bottom-right"
];
const LASSO_MIN_LENGTH = 26;
const LASSO_MAX_LENGTH = 56;
const DEFAULT_LASSO_BALL = {
	skin: "classic",
	position: "bottom",
	length: LASSO_MIN_LENGTH,
	balance: true
};
const DEFAULT_AVATAR = "deepseek-avatar-square.gif";
const EMPTY_QUOTA_VIEW = {
	rows: [],
	current: "",
	state: "unavailable",
	refreshedAt: ""
};
/**
* Until the host publishes chrome the menu must not tick a model the profile never
* chose: the host resolves both tracks, including following the main window.
*/
const noSelection = {
	provider: "",
	model: ""
};
let chrome = {
	overlay: noSelection,
	background: noSelection,
	selectionEnabled: true,
	lassoEnabled: true,
	lassoBall: DEFAULT_LASSO_BALL,
	lassoBalance: {
		text: null,
		state: "unavailable"
	},
	lassoQuota: EMPTY_QUOTA_VIEW,
	millifractionEnabled: false,
	openMain: false,
	catalog: { groups: [] },
	update: null
};
let avatarToken = 0;
/** The avatar src the page is showing, reused by the lasso follower's avatar skin. */
let lastAvatarSrc = "";
let appearance = readAppearanceEnv();
process.title = "dsh-orb-helper";
if (!socketAddress || !token) {
	console.error("dsh-orb helper: socket environment is missing");
	process.exit(1);
}
if (process.platform === "darwin") app.setActivationPolicy?.("accessory");
let currentSessionId = "";
let win;
let resizeState;
let tccWait;
let overlays;
let placement;
let live;
let quitting = false;
let buffer = "";
/**
 * P3 R4a: our own "maximized" state. The floating window is frameless and not
 * OS-maximizable, so maximize is setBounds(workArea) with the pre-maximize bounds
 * remembered here; any geometry change (expand, collapse, drag) restores first.
 */
let savedPanelBounds;
/** P3 F4: content size captured with the pre-maximize bounds, persisted on restore. */
let savedPanelSize;
let maximized = false;
/**
 * P3 R5: quota peek state. While the ball is collapsed (96x96 window) a hover on the
 * ball widens the window just enough to host the quota popover, then shrinks it back.
 */
let quotaPeeking = false;
/**
 * Ball screen position captured when a quota peek opens. A peek-sized window is
 * neither collapsed nor panel-shaped, so geometry read-backs need the real ball
 * origin instead of deriving it from window bounds.
 * P3 F8: deliberately undefined until applyQuotaPeek really opens a peek. The old
 * {x:0,y:0} initial value was read as a valid origin by currentBallOrigin().
 */
let peekBallOrigin;
/** Last bookmark payload, re-sent when the page reloads without a socket reconnect. */
let lastAgentItems = [];
/**
* The page reports its pin as it loads, which can happen before this process has the host
* socket. Keep the last value and send it on connect so the host never keeps a stale pin.
*/
let lastPinned;
let voiceHotkeyTimer;
/**
* Global voice gestures. Electron's globalShortcut cannot distinguish the right
* Ctrl/Alt keys, so poll the Win32 key state through koffi (already a dependency of
* the helper). Right Ctrl is hold-to-talk, right Alt toggles the same start/stop cycle.
*/
async function startVoiceHotkeyPolling() {
	if (voiceHotkeyTimer !== void 0) return;
	try {
		const { default: koffi } = await import("koffi");
		const user32 = koffi.load("user32.dll");
		const GetAsyncKeyState = user32.func("short __stdcall GetAsyncKeyState(int)");
		const VK_RCONTROL = 163;
		const VK_RMENU = 165;
		let controlDown = false;
		let altDown = false;
		/**
		* P6: an Alt tap starts voice on release, not on press. The injector's first
		* press waits for the PowerShell child to compile and report READY (~2.6s), so
		* a start fired on the press edge would be followed by a stop before WeChat
		* ever shows its voice ball. Firing on release also means the physical Alt is
		* no longer held when the injector types WeChat's Ctrl+Win chord.
		*/
		const altTap = createTapDetector({ maxTapMs: 500 });
		voiceHotkeyTimer = setInterval(() => {
			if (!win || win.isDestroyed()) return;
			if (!win.isFocused()) {
				altTap.reset();
				altDown = false;
				if (controlDown) {
					controlDown = false;
					win.webContents.send("orb:voice-hotkey", { key: "control", down: false });
				}
				return;
			}
			const control = (Number(GetAsyncKeyState(VK_RCONTROL)) & 32768) !== 0;
			const alt = (Number(GetAsyncKeyState(VK_RMENU)) & 32768) !== 0;
			if (control !== controlDown) {
				controlDown = control;
				win.webContents.send("orb:voice-hotkey", {
					key: "control",
					down: control
				});
			}
			if (alt && !altDown) altTap.press(Date.now(), true);
			if (!alt && altDown) {
				const edge = altTap.release(Date.now(), true);
				if (edge.start) win.webContents.send("orb:voice-hotkey", { key: "alt", down: true });
			}
			altDown = alt;
		}, 35);
	} catch (error) {
		console.error(`dsh-orb helper: global voice hotkeys unavailable: ${error instanceof Error ? error.message : String(error)}`);
	}
}
app.on("before-quit", () => {
	quitting = true;
	if (voiceHotkeyTimer !== void 0) clearInterval(voiceHotkeyTimer);
	live?.destroy();
});
app.on("window-all-closed", () => {
	app.quit();
});
app.whenReady().then(async () => {
	// P6.3: a frameless helper has no menu; an accidental Alt must not activate one.
	Menu.setApplicationMenu(null);
	if (process.platform === "darwin") app.dock?.hide();
	win = openWindow();
	void startVoiceHotkeyPolling();
	try {
		overlays = await attachOverlays({
			ball: () => win,
			write
		});
	} catch (error) {
		console.error(`dsh-orb helper: overlays did not open: ${error instanceof Error ? error.message : String(error)}`);
	}
	placement = new FloatingPlacement(win, (point) => {
		const display = screen.getDisplayNearestPoint({
			x: Math.round(point.x),
			y: Math.round(point.y)
		});
		return {
			bounds: display.bounds,
			workArea: display.workArea
		};
	}, () => screen.getAllDisplays().map((display) => display.bounds));
	// P6.3: never let Alt open the native menu or steal the keyboard
	// while the user edits dictated text.
	win.webContents.on("before-input-event", (event, input) => {
		if (input.key === "Alt" || input.code === "AltRight") event.preventDefault();
	});
	win.webContents.on("did-finish-load", () => {
		if (win && !win.isVisible()) win.showInactive();
		pushAppearance();
		if (win && !win.isDestroyed()) {
			win.webContents.send("orb:lasso-enabled", chrome.lassoEnabled);
			sendLassoSatellite();
			sendQuotaRows();
			sendModels();
			applyStrip(lastAgentItems.length > 0);
			if (lastAgentItems.length > 0) win.webContents.send("orb:agents", lastAgentItems);
		}
	});
	nativeTheme.on("updated", () => {
		pushAppearance();
	});
	applyAppearance();
	await win.loadFile(fileURLToPath(new URL("../assets/floating.html", import.meta.url)), { search: process.env.PERSONAL_CORE_SELFTEST === undefined ? "" : `selftest=${process.env.PERSONAL_CORE_SELFTEST}` });
	connect(0);
	setTimeout(() => {
		void prewarmStaffState();
	}, 2500);
});
ipcMain.handle("orb:expand", (event, expanded) => {
	if (!fromBall(event) || !placement || typeof expanded !== "boolean") return {
		expanded: false,
		horizontal: "left",
		vertical: "up",
		docked: void 0,
		strip: 0
	};
	return placement.setExpanded(expanded);
});
/**
 * P3 R4a: maximize toggle for the expanded panel. The window is frameless and not
 * OS-maximizable, so "maximize" is our own setBounds(workArea) with the pre-maximize
 * bounds remembered. Returns whether the window is maximized after the call.
 */
function applyWindowMaximizeToggle() {
	if (!win || win.isDestroyed()) return false;
	if (maximized) {
		restoreFromMaximize();
		return false;
	}
	// P3 F8 protection: a quota peek is a transient hover layout, not a panel size.
	// Close it before the maximize layout so the restore target is a real panel.
	if (quotaPeeking) applyQuotaPeek(false);
	// P3 R5: never maximize out of a quota peek — the peek bounds are not a panel.
	if (placement?.docked !== void 0 || isCollapsed(win.getBounds()) || isPeekBounds(win.getBounds())) return false;
	maximized = true;
	savedPanelBounds = { ...win.getBounds() };
	// P3 F4: remember the pre-maximize content size now; the restore writes it back.
	// A resize debounce that raced this call can never read the work-area bounds.
	savedPanelSize = panelSizeFromBounds(savedPanelBounds, placement?.stripWidth ?? 0);
	const display = screen.getDisplayMatching(savedPanelBounds);
	win.setResizable(true);
	win.setBounds(display.workArea);
	win.webContents.send("orb:maximized", true);
	return true;
}
/** Undo the maximize: back to the saved bounds, flag down, page informed. */
function restoreFromMaximize() {
	if (!maximized || !win || win.isDestroyed()) return false;
	maximized = false;
	if (savedPanelBounds !== void 0) win.setBounds({ ...savedPanelBounds });
	// P3 F4: write back the size captured before the maximize. The resize event
	// fired by this setBounds may be debounced or skipped (e.g. followed at once by
	// a collapse), so persistence must not depend on it.
	if (savedPanelSize !== void 0) {
		panelSize = { ...savedPanelSize };
		savePanelSize();
	}
	savedPanelBounds = void 0;
	savedPanelSize = void 0;
	win.webContents.send("orb:maximized", false);
	return true;
}
/**
 * P3 R5: a collapsed ball hover widens the 96x96 window just enough to host the
 * quota popover next to the ball. Peek bounds are kept well under the smallest
 * real panel so geometry read-backs can tell a peek apart from an expand.
 */
const QUOTA_PEEK_WIDTH = 266;
const QUOTA_PEEK_HEIGHT = 240;
function isPeekBounds(bounds) {
	return bounds.width > 100 && bounds.width <= QUOTA_PEEK_WIDTH + BALL_WINDOW_SLOP
		&& bounds.height > 100 && bounds.height <= QUOTA_PEEK_HEIGHT + BALL_WINDOW_SLOP;
}
function applyQuotaPeek(open) {
	if (!win || win.isDestroyed() || !placement) return { peeking: false };
	if (open) {
		const bounds = win.getBounds();
		if (isPeekBounds(bounds)) {
			// P3 F8: only a peek this process opened has a captured origin. Stale
			// peek-sized bounds (a cold-start race) are healed back to a real ball
			// rather than reported as a peek with no origin.
			if (quotaPeeking && peekBallOrigin !== void 0) return { peeking: true };
			win.setBounds(collapsedWindowBounds(placement.fallbackBallOrigin(bounds)));
			return { peeking: false };
		}
		if (maximized || placement.docked !== void 0 || !isCollapsed(bounds)) return { peeking: false };
		// P3 R5/F8: capture the ball screen position *before* growing the window; this
		// is the only authoritative origin for peek-sized bounds read-backs.
		peekBallOrigin = {
			x: bounds.x + 12,
			y: bounds.y + 12
		};
		const workArea = placement.displayAt(center(bounds)).workArea;
		// Grow toward the side the panel itself would open toward, keeping the ball
		// pinned at its screen position (ball at viewport 12,12 or mirrored).
		const width = QUOTA_PEEK_WIDTH;
		const height = QUOTA_PEEK_HEIGHT;
		const toLeft = peekBallOrigin.x + 36 - workArea.x > workArea.width / 2;
		const xOpen = toLeft ? peekBallOrigin.x - (width - 84) : peekBallOrigin.x - 12;
		const xFits = xOpen >= workArea.x - 12 && xOpen + width <= workArea.x + workArea.width + 12;
		const x = xFits ? xOpen : (toLeft ? peekBallOrigin.x - 12 : peekBallOrigin.x - (width - 84));
		const yTop = peekBallOrigin.y - 12;
		const yFits = yTop + height <= workArea.y + workArea.height + 12;
		const y = yFits ? yTop : Math.max(peekBallOrigin.y - (height - 84), workArea.y - 12);
		quotaPeeking = true;
		const peekX = Math.round(clamp$1(x, workArea.x - 12, workArea.x + workArea.width - width + 12));
		const peekY = Math.round(clamp$1(y, workArea.y - 12, workArea.y + workArea.height - height + 12));
		win.setBounds({
			x: peekX,
			y: peekY,
			width,
			height
		});
		return { peeking: true, grewLeft: peekX < bounds.x, grewUp: peekY < bounds.y };
	}
	quotaPeeking = false;
	if (placement.docked === void 0 && !maximized && isPeekBounds(win.getBounds())) {
		// P3 F8: the capture belongs to the peek that is closing; if it is somehow
		// missing, fall back to a real screen point — never the uninitialised (0,0).
		const origin = peekBallOrigin !== void 0 ? peekBallOrigin : placement.fallbackBallOrigin(win.getBounds());
		win.setBounds(collapsedWindowBounds(origin));
	}
	peekBallOrigin = void 0;
	return { peeking: false };
}
ipcMain.handle("orb:window-maximize", (event) => {
	if (!fromBall(event) || !win || win.isDestroyed()) return false;
	return applyWindowMaximizeToggle();
});
ipcMain.handle("orb:is-focused", (event) => {
	if (!fromBall(event) || !win || win.isDestroyed()) return false;
	return win.isFocused();
});
ipcMain.handle("orb:quota-peek", (event, open) => {
	if (!fromBall(event) || !win || win.isDestroyed()) return { peeking: false };
	return applyQuotaPeek(open === true);
});
/**
* The page's own geometry sync. Chips are rendered from the page's list while the reserved
* strip width lives here, so a state message missed across a page load would leave the
* panel over them. Re-applying the reservation from this side heals that in one round trip.
*/
/**
 * Custom edge resize. A transparent frameless window has no native resize
 * border on Windows, so the renderer sends its pointer's screen coordinates and
 * this side moves the window with setBounds.
 */
ipcMain.on("orb:resize-start", (event, payload) => {
	if (!fromBall(event) || !win || win.isDestroyed() || !win.isResizable() || maximized || quotaPeeking) return;
	if (payload === null || typeof payload !== "object") return;
	const dir = typeof payload.dir === "string" ? payload.dir : "";
	if (!/^(n|s|e|w|ne|nw|se|sw)$/.test(dir)) return;
	if (!Number.isFinite(payload.screenX) || !Number.isFinite(payload.screenY)) return;
	const bounds = win.getBounds();
	const display = screen.getDisplayMatching(bounds);
	resizeState = {
		dir,
		screenX: payload.screenX,
		screenY: payload.screenY,
		bounds,
		workArea: display.workArea
	};
});
ipcMain.on("orb:resize-move", (event, payload) => {
	if (!fromBall(event) || !win || win.isDestroyed() || resizeState === void 0) return;
	if (payload === null || typeof payload !== "object") return;
	if (!Number.isFinite(payload.screenX) || !Number.isFinite(payload.screenY)) return;
	const dx = payload.screenX - resizeState.screenX;
	const dy = payload.screenY - resizeState.screenY;
	const start = resizeState.bounds;
	const area = resizeState.workArea;
	const minWidth = PANEL_MIN_SIZE.width + 24;
	const minHeight = PANEL_MIN_SIZE.height + 24;
	const right = start.x + start.width;
	const bottom = start.y + start.height;
	let x = start.x;
	let y = start.y;
	let width = start.width;
	let height = start.height;
	if (resizeState.dir.includes("e")) width = Math.max(minWidth, start.width + dx);
	if (resizeState.dir.includes("s")) height = Math.max(minHeight, start.height + dy);
	if (resizeState.dir.includes("w")) {
		width = Math.max(minWidth, start.width - dx);
		x = right - width;
	}
	if (resizeState.dir.includes("n")) {
		height = Math.max(minHeight, start.height - dy);
		y = bottom - height;
	}
	width = Math.min(width, area.width);
	height = Math.min(height, area.height);
	x = Math.max(area.x, Math.min(x, area.x + area.width - width));
	y = Math.max(area.y, Math.min(y, area.y + area.height - height));
	win.setBounds({
		x: Math.round(x),
		y: Math.round(y),
		width: Math.round(width),
		height: Math.round(height)
	});
});
ipcMain.on("orb:resize-end", (event) => {
	if (!fromBall(event)) return;
	resizeState = void 0;
});
ipcMain.handle("orb:sync-strip", (event) => {
	if (!fromBall(event) || !placement) return {
		expanded: false,
		horizontal: "left",
		vertical: "up",
		docked: void 0,
		strip: 0
	};
	return placement.setStrip(lastAgentItems.length > 0 ? 208 : 0);
});
ipcMain.on("orb:drag-press", (event) => {
	if (!fromBall(event) || !placement) return;
	placement.press(cursorPoint());
});
ipcMain.on("orb:drag-begin", (event) => {
	if (!fromBall(event) || !placement) return;
	placement.beginDrag();
});
ipcMain.on("orb:drag-move", (event, canDock) => {
	if (!fromBall(event) || !placement) return;
	placement.dragTo(cursorPoint(), canDock !== false);
});
ipcMain.on("orb:lasso-start", (event) => {
	if (!fromBall(event) || !overlays) return;
	const point = cursorPoint();
	const display = screen.getDisplayNearestPoint({
		x: Math.round(point.x),
		y: Math.round(point.y)
	});
	overlays.lassoStart(point, {
		x: display.bounds.x,
		y: display.bounds.y,
		width: display.bounds.width,
		height: display.bounds.height,
		scale: display.scaleFactor
	});
});
ipcMain.on("orb:lasso-point", (event) => {
	if (!fromBall(event) || !overlays) return;
	overlays.lassoPoint(cursorPoint());
});
ipcMain.on("orb:lasso-end", (event) => {
	if (!fromBall(event) || !overlays) return;
	overlays.lassoEnd();
});
ipcMain.on("orb:lasso-cancel", (event) => {
	if (!fromBall(event) || !overlays) return;
	overlays.lassoCancel();
});
ipcMain.on("orb:lasso-dismiss", (event, id) => {
	if (!fromBall(event)) return;
	if (typeof id === "string" && id !== "") write({
		type: "lasso-dismiss",
		id
	});
});
ipcMain.handle("orb:load-image", async (event, ref, thumb) => {
	if (!fromBall(event)) return void 0;
	if (!isImageRef(ref)) return void 0;
	const image = await fetchAttachment(ref, thumb === true);
	if (image === void 0) return void 0;
	return `data:${image.mime};base64,${image.body.toString("base64")}`;
});
ipcMain.handle("orb:preview-image", async (event, ref) => {
	if (!fromBall(event) || !isImageRef(ref)) return false;
	const image = await fetchAttachment(ref, false);
	if (image === void 0) return false;
	return overlays?.deliver({
		type: "lasso-preview",
		src: `data:${image.mime};base64,${image.body.toString("base64")}`,
		locale: uiLanguage()
	}) === true;
});
ipcMain.handle("orb:drag-end", async (event, canDock) => {
	if (!fromBall(event) || !placement) return { docked: void 0 };
	const cursor = cursorPoint();
	const result = await placement.endDrag(cursor, canDock !== false);
	logDockDiagnostics(cursor, result);
	return result;
});
function cursorPoint() {
	const point = screen.getCursorScreenPoint();
	return {
		x: point.x,
		y: point.y
	};
}
ipcMain.handle("orb:unsnap", async (event) => {
	if (!fromBall(event) || !placement) return { docked: void 0 };
	return placement.unsnap();
});
ipcMain.on("orb:prompt", (event, text, lassoId) => {
	if (!fromBall(event)) return;
	write({
		type: "prompt",
		text,
		...typeof lassoId === "string" && lassoId !== "" ? { lassoId } : {}
	});
});
ipcMain.on("orb:question-answer", (event, payload) => {
	if (!fromBall(event)) return;
	if (typeof payload !== "object" || payload === null) return;
	const record = payload;
	write({
		type: "question-answer",
		id: record.id,
		answers: record.answers
	});
});
ipcMain.on("orb:question-cancel", (event, id) => {
	if (!fromBall(event)) return;
	write({
		type: "question-cancel",
		id
	});
});
ipcMain.on("orb:history", (event) => {
	if (!fromBall(event)) return;
	write({ type: "history" });
});
ipcMain.on("orb:open", (event, sessionId) => {
	if (!fromBall(event)) return;
	if (typeof sessionId === "string") write({
		type: "open",
		sessionId
	});
});
ipcMain.handle("orb:staff-state", (event) => {
	if (!fromBall(event)) return Promise.resolve({
		ok: false,
		error: "unauthorized"
	});
	return fetchStaffState();
});
ipcMain.handle("orb:usage", (event, sessionId) => {
	if (!fromBall(event)) return Promise.resolve({
		ok: false,
		error: "unauthorized"
	});
	const target = typeof sessionId === "string" && sessionId !== "" ? sessionId : currentSessionId;
	if (target === "") return Promise.resolve({
		ok: false,
		error: "no-session"
	});
	return fetchSessionUsage(target);
});
/** "+" on a workspace group: create a session in that workspace, then open it here. */
ipcMain.handle("orb:new-in-workspace", (event, workspaceId) => {
	if (!fromBall(event)) return Promise.resolve({
		ok: false,
		error: "unauthorized"
	});
	if (typeof workspaceId !== "string" || workspaceId === "" || workspaceId.length > 200) return Promise.resolve({
		ok: false,
		error: "invalid-workspace"
	});
	return createStaffSession(workspaceId);
});
ipcMain.handle("orb:voice-http-start", (event) => {
	if (!fromBall(event)) return Promise.resolve({
		ok: false,
		error: "unauthorized"
	});
	return callVoiceRoute("start");
});
ipcMain.handle("orb:voice-http-stop", (event) => {
	if (!fromBall(event)) return Promise.resolve({
		ok: false,
		error: "unauthorized"
	});
	return callVoiceRoute("stop");
});
const MAX_STAFF_RESPONSE_BYTES = 2097152;
function orbHttpRequest(path, method, body, timeoutMs = 15e3) {
	const port = Number(webPort);
	if (!Number.isInteger(port) || port <= 0 || !token) return Promise.resolve({
		ok: false,
		error: "helper is not connected to the orb host"
	});
	return new Promise((resolve) => {
		const req = request({
			hostname: "127.0.0.1",
			port,
			path,
			method,
			headers: {
				"x-dsh-orb-helper": token,
				...body !== void 0 ? {
					"content-type": "application/json",
					"content-length": Buffer.byteLength(body)
				} : {}
			}
		}, (res) => {
			const chunks = [];
			let size = 0;
			res.on("data", (chunk) => {
				size += chunk.length;
				if (size > MAX_STAFF_RESPONSE_BYTES) {
					req.destroy();
					resolve({
						ok: false,
						error: "response too large"
					});
					return;
				}
				chunks.push(chunk);
			});
			res.on("end", () => {
				const text = Buffer.concat(chunks).toString("utf8");
				if (res.statusCode !== 200) {
					let message = text;
					try {
						const parsed = JSON.parse(text);
						if (typeof parsed === "object" && parsed !== null) {
							const error = parsed.error;
							if (typeof error === "string") message = error;
						}
					} catch {}
					resolve({
						ok: false,
						status: res.statusCode,
						error: message || `HTTP ${res.statusCode}`
					});
					return;
				}
				resolve({
					ok: true,
					body: text
				});
			});
		});
		req.setTimeout(timeoutMs, () => {
			req.destroy();
			resolve({
				ok: false,
				error: "request timed out"
			});
		});
		req.on("error", (error) => resolve({
			ok: false,
			error: error.message
		}));
		req.end(body);
	});
}
async function fetchSessionUsage(sessionId) {
	const response = await orbHttpRequest(`/.dsh-orb/usage?session=${encodeURIComponent(sessionId)}`, "GET", void 0, 15e3);
	if (!response.ok || response.body === void 0) return response;
	try {
		return {
			...response,
			parsed: JSON.parse(response.body)
		};
	} catch {
		return {
			ok: false,
			error: "usage response was not valid JSON"
		};
	}
}
async function fetchStaffState() {
	const response = await orbHttpRequest("/.dsh-orb/staff/state", "GET", void 0, 45e3);
	if (!response.ok || response.body === void 0) return response;
	try {
		return {
			...response,
			parsed: JSON.parse(response.body)
		};
	} catch {
		return {
			ok: false,
			error: "staff state response was not valid JSON"
		};
	}
}
/**
 * Warm the host's staff snapshot right after startup so the first open of the
 * session drawer is instant (the uncached scan walks every session on disk).
 * Failures are silent: the drawer still loads on demand.
 */
async function prewarmStaffState(attempt = 0) {
	try {
		const response = await fetchStaffState();
		if (response.ok === true) return;
	} catch {}
	if (attempt >= 3) return;
	setTimeout(() => {
		void prewarmStaffState(attempt + 1);
	}, 4e3);
}
async function createStaffSession(workspaceId) {
	const response = await orbHttpRequest("/.dsh-orb/staff/session", "POST", JSON.stringify({ workspaceId }));
	if (!response.ok || response.body === void 0) return {
		ok: false,
		error: response.error ?? "create failed"
	};
	try {
		const parsed = JSON.parse(response.body);
		if (parsed.ok === true && typeof parsed.sessionId === "string" && parsed.sessionId !== "") write({
			type: "open",
			sessionId: parsed.sessionId
		});
		return parsed;
	} catch {
		return {
			ok: false,
			error: "staff session response was not valid JSON"
		};
	}
}
async function callVoiceRoute(action) {
	const response = await orbHttpRequest(`/.dsh-orb/voice/${action}`, "POST", "{}");
	if (!response.ok || response.body === void 0) return response;
	try {
		return {
			...response,
			parsed: JSON.parse(response.body)
		};
	} catch {
		return {
			ok: false,
			error: `voice ${action} response was not valid JSON`
		};
	}
}
/** The quota card's "open the quota panel" affordance: same path the menu row uses. */
ipcMain.on("orb:open-main", (event) => {
	if (!fromBall(event)) return;
	write({ type: "open-main" });
});
ipcMain.on("orb:agent-open", (event, sessionId) => {
	if (!fromBall(event)) return;
	if (typeof sessionId === "string") write({
		type: "agent-open",
		sessionId
	});
});
ipcMain.on("orb:agent-dismiss", (event, sessionId) => {
	if (!fromBall(event)) return;
	if (typeof sessionId === "string") write({
		type: "agent-dismiss",
		sessionId
	});
});
ipcMain.on("orb:new", (event) => {
	if (!fromBall(event)) return;
	write({ type: "new" });
});
ipcMain.on("orb:permission", (event, preset) => {
	if (!fromBall(event)) return;
	if (typeof preset === "string") write({
		type: "permission",
		preset
	});
});
ipcMain.on("orb:select-model", (event, payload) => {
	if (!fromBall(event)) return;
	const role = payload?.role;
	const selection = payload?.selection;
	if (role !== "overlay" && role !== "background") return;
	if (typeof selection?.provider !== "string" || selection.provider === "" || selection.provider.length > 200) return;
	if (typeof selection?.model !== "string" || selection.model === "" || selection.model.length > 200) return;
	const next = {
		provider: selection.provider,
		model: selection.model
	};
	if (typeof selection.reasoningEffort === "string" && selection.reasoningEffort !== "") next.reasoningEffort = selection.reasoningEffort;
	write({
		type: role === "overlay" ? "set-overlay" : "set-background",
		selection: next
	});
});
ipcMain.on("orb:stop", (event) => {
	if (!fromBall(event)) return;
	write({ type: "stop" });
});
ipcMain.on("orb:pinned", (event, pinned) => {
	if (!fromBall(event)) return;
	lastPinned = pinned === true;
	write({
		type: "pinned",
		pinned: lastPinned
	});
});
ipcMain.on("orb:activity", (event) => {
	if (!fromBall(event)) return;
	write({ type: "activity" });
});
ipcMain.on("orb:copy", (event, text) => {
	if (!fromBall(event)) return;
	if (typeof text !== "string" || text.length > 1e6) return;
	clipboard.writeText(text);
});
ipcMain.handle("orb:read-clipboard", (event) => {
	if (!fromBall(event)) return "";
	const text = clipboard.readText();
	return text.length > 1e5 ? "" : text;
});
ipcMain.handle("orb:menu", async (event) => {
	if (!fromBall(event) || !win) return;
	write({ type: "menu" });
	await showMenu(win);
});
ipcMain.on("orb:open-external", (event, url) => {
	if (!fromBall(event)) return;
	if (typeof url !== "string" || !/^https?:\/\//i.test(url) || url.length > 4e3) return;
	shell.openExternal(url);
});
ipcMain.on("orb:open-path", (event, rawPath) => {
	if (!fromBall(event)) return;
	if (typeof rawPath !== "string") return;
	const target = rawPath.trim();
	if (target === "" || target.length > 4e3 || !isAbsolute(target)) return;
	if (!existsSync(target)) return;
	void shell.openPath(target).then((failure) => {
		if (failure !== "") shell.showItemInFolder(target);
	}).catch(() => {});
});
ipcMain.handle("orb:tcc-status", (event) => {
	if (!fromBall(event)) return tccUnavailable();
	return askTcc({ type: "tcc" });
});
ipcMain.handle("orb:tcc-open", (event, right) => {
	if (!fromBall(event)) return tccUnavailable();
	if (right !== "screen" && right !== "accessibility") return tccUnavailable();
	return askTcc({
		type: "tcc-open",
		right
	});
});
function openWindow() {
	loadPanelSize();
	const bounds = initialWindowBounds(screen.getPrimaryDisplay().workArea);
	const created = new BrowserWindow({
		title: "dsh-orb",
		x: bounds.x,
		y: bounds.y,
		width: bounds.width,
		height: bounds.height,
		frame: false,
		transparent: true,
		alwaysOnTop: true,
		resizable: false,
		movable: true,
		minimizable: false,
		maximizable: false,
		fullscreenable: false,
		skipTaskbar: true,
		hasShadow: false,
		focusable: true,
		show: false,
		backgroundColor: "#00000000",
		roundedCorners: false,
		...process.platform === "win32" ? { thickFrame: true } : {},
		...process.platform === "darwin" ? { type: "panel" } : {},
		webPreferences: {
			preload: fileURLToPath(new URL("../preload.cjs", import.meta.url)),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true
		}
	});
	denyWindowPermissions(created);
	created.setAlwaysOnTop(true, "screen-saver");
	if (process.platform === "darwin") created.setVisibleOnAllWorkspaces(true, {
		visibleOnFullScreen: true,
		skipTransformProcessType: true
	});
	created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	created.webContents.on("context-menu", (event, params) => {
		if (params?.isEditable || params?.hasSelection) return;
		event.preventDefault();
		write({ type: "menu" });
		setTimeout(() => {
			showMenu(created);
		}, 30);
	});
	created.webContents.on("will-navigate", (event) => {
		event.preventDefault();
	});
	created.on("closed", () => {
		if (!quitting) app.quit();
	});
	/** Persist a user resize; programmatic expand/collapse is guarded by isResizable(). */
	let resizeTimer;
	created.on("resize", () => {
		if (!created.isResizable() || created.isDestroyed()) return;
		// P3 R4a: the maximize toggle's setBounds(workArea) must never be read as a
		// user resize, or it would overwrite the persisted panel size.
		if (maximized) return;
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(() => {
			if (created.isDestroyed() || !created.isResizable()) return;
			// P3 F4: a timer armed before a maximize/peek can fire after the window
			// changed shape; never persist those bounds as the panel size.
			if (maximized || quotaPeeking) return;
			const active = typeof placement === "undefined" ? undefined : placement;
			if (active?.docked !== undefined) return;
			const next = panelSizeFromBounds(created.getBounds(), active?.stripWidth ?? 0);
			if (next === void 0) return;
			panelSize = next;
			savePanelSize();
		}, 300);
	});
	created.on("blur", () => {
		if (created.isDestroyed() || !created.isVisible()) return;
		// P3 R5: a blur while the quota peek window is up first shrinks it back to
		// the 96x96 ball, so the renderer's collapse path works on real bounds.
		if (typeof placement !== "undefined" && placement.docked === void 0 && isPeekBounds(created.getBounds())) {
			applyQuotaPeek(false);
		}
		created.webContents.send("orb:blur");
	});
	created.once("ready-to-show", () => {
		created.showInactive();
		const shown = created.getBounds();
		console.error(`dsh-orb helper: ball ${shown.x},${shown.y} ${shown.width}x${shown.height}`);
	});
	return created;
}
function connect(attempt) {
	if (quitting) return;
	const colon = socketAddress.lastIndexOf(":");
	const host = socketAddress.slice(0, colon);
	const port = Number(socketAddress.slice(colon + 1));
	const socket = createConnection({
		host,
		port
	});
	socket.setEncoding("utf8");
	let opened = false;
	socket.on("connect", () => {
		opened = true;
		live = socket;
		buffer = "";
		socket.write(`${JSON.stringify({
			type: "hello",
			token,
			pid: process.pid
		})}\n`);
		if (lastPinned !== void 0) write({
			type: "pinned",
			pinned: lastPinned
		});
		const ids = chromeWindowIds();
		if (ids.length > 0) write({
			type: "chrome-windows",
			ids
		});
	});
	socket.on("data", (chunk) => {
		buffer += chunk;
		const parts = buffer.split("\n");
		buffer = parts.pop() ?? "";
		for (const part of parts) {
			if (!part.trim()) continue;
			let message;
			try {
				message = JSON.parse(part);
			} catch {
				continue;
			}
			deliver(message);
		}
	});
	socket.on("error", () => {});
	socket.on("close", () => {
		if (live === socket) live = void 0;
		if (quitting) return;
		if (opened) {
			app.quit();
			return;
		}
		if (attempt >= 30) {
			console.error("dsh-orb helper: host socket did not open");
			app.exit(1);
			return;
		}
		setTimeout(() => connect(attempt + 1), 300);
	});
}
function deliver(message) {
	if (overlays?.deliver(message)) return;
	if (typeof message !== "object" || message === null || !win) return;
	const record = message;
	if (record.type === "session") {
		currentSessionId = typeof record.sessionId === "string" ? record.sessionId : currentSessionId;
		win.webContents.send("orb:session", record.sessionId);
		return;
	}
	if (record.type === "block") {
		win.webContents.send("orb:block", message);
		return;
	}
	if (record.type === "block-drop") {
		win.webContents.send("orb:block-drop", record.key);
		return;
	}
	if (record.type === "turn") {
		if (record.running === true) overlays?.lassoCancel();
		win.webContents.send("orb:turn", message);
		return;
	}
	if (record.type === "status") {
		win.webContents.send("orb:status", record.text);
		return;
	}
	if (record.type === "update") {
		const text = updateStatusText(record, menuZh());
		if (text !== "") win.webContents.send("orb:status", text);
		return;
	}
	if (record.type === "question") {
		win.webContents.send("orb:question", message);
		return;
	}
	if (record.type === "question-clear") {
		win.webContents.send("orb:question-clear", record.id);
		return;
	}
	if (record.type === "question-error") {
		win.webContents.send("orb:question-error", message);
		return;
	}
	if (record.type === "permission") {
		win.webContents.send("orb:permission", record.preset);
		return;
	}
	if (record.type === "history") {
		win.webContents.send("orb:history", record.items);
		return;
	}
	if (record.type === "agents") {
		const items = record.items;
		lastAgentItems = Array.isArray(items) ? items : [];
		win.webContents.send("orb:agents", lastAgentItems);
		applyStrip(lastAgentItems.length > 0);
		return;
	}
	if (record.type === "reset") {
		win.webContents.send("orb:reset");
		return;
	}
	if (record.type === "new-session") {
		win.webContents.send("orb:new-session", {
			created: record.created === true,
			sessionId: typeof record.sessionId === "string" ? record.sessionId : ""
		});
		return;
	}
	if (record.type === "pin") {
		win.webContents.send("orb:pin");
		return;
	}
	if (record.type === "unpin") {
		win.webContents.send("orb:unpin");
		return;
	}
	if (record.type === "voice-hold") {
		win.webContents.send("orb:voice-hold", record.hold === true);
		return;
	}
	if (record.type === "voice-mode") {
		const mode = record.mode;
		if (mode === "off" || mode === "wake" || mode === "command" || mode === "interject") win.webContents.send("orb:voice-mode", mode);
		return;
	}
	if (record.type === "voice-level" && typeof record.value === "number") {
		win.webContents.send("orb:voice-level", record.value);
		return;
	}
	if (record.type === "voice-speech") {
		win.webContents.send("orb:voice-speech", record.open === true);
		return;
	}
	if (record.type === "voice-prompt" && typeof record.text === "string") {
		win.webContents.send("orb:voice-prompt", record.text);
		return;
	}
	if (record.type === "chrome") {
		chrome = readChrome(record);
		if (win && !win.isDestroyed()) win.webContents.send("orb:lasso-enabled", chrome.lassoEnabled);
		sendLassoSatellite();
		sendModels();
		pushAppearance();
		return;
	}
	if (record.type === "lasso-balance") {
		// P5: the multi-channel quota entry is retired from the ball — never show a
		// balance string on the satellite, even while the host still pushes updates.
		chrome.lassoBalance = {
			text: null,
			state: "unavailable"
		};
		sendLassoSatellite();
		return;
	}
	if (record.type === "lasso-quota") {
		// P5: no quota popover/card — keep the view empty so the ball hover never
		// opens a quota peek.
		chrome.lassoQuota = EMPTY_QUOTA_VIEW;
		sendQuotaRows();
		return;
	}
	if (record.type === "appearance") {
		const next = readAppearanceMessage(message);
		if (next.theme !== void 0) appearance.theme = next.theme;
		if (next.locale !== void 0) appearance.locale = next.locale;
		applyAppearance();
		return;
	}
	if (record.type === "avatar") {
		loadAvatar(readAvatarChoice(record));
		return;
	}
	if (record.type === "tcc") {
		const wait = tccWait;
		tccWait = void 0;
		wait?.(record.status);
	}
}
/** Ball plus overlays: the windows the host must skip when it picks an observation window. */
function chromeWindowIds() {
	return collectChromeWindowIds([win, ...overlays?.chromeWindows() ?? []], process.platform);
}
/**
* The bookmark strip lives beside the panel inside one transparent window, so
* the window widens while bookmarks exist and shrinks back when they clear.
* The renderer learns the applied geometry through `orb:expand-state`.
*/
function applyStrip(present) {
	if (!placement) return;
	const state = placement.setStrip(present ? 208 : 0);
	if (win && !win.isDestroyed()) win.webContents.send("orb:expand-state", state);
}
function fromBall(event) {
	if (!win || win.isDestroyed()) return false;
	return event.sender === win.webContents;
}
function tccUnavailable() {
	return {
		applicable: false,
		appName: "",
		screen: "granted",
		accessibility: "granted"
	};
}
function askTcc(message) {
	const previous = tccWait;
	tccWait = void 0;
	previous?.(tccUnavailable());
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			if (tccWait !== finish) return;
			tccWait = void 0;
			resolve(tccUnavailable());
		}, 3e3);
		const finish = (status) => {
			clearTimeout(timer);
			resolve(status ?? tccUnavailable());
		};
		tccWait = finish;
		write(message);
	});
}
function write(message) {
	if (!live) return;
	live.write(`${JSON.stringify(message)}\n`);
}
/**
* Docking diagnostics, off unless `DSH_ORB_DOCK_DEBUG` is set. One stderr line per
* drag release: the cursor the drag ended on, the window bounds the OS applied,
* every display with its scaleFactor, and the decision. A machine that will not
* dock reports here, which is the only way to diagnose a display/DPI layout we
* cannot reproduce.
*/
function logDockDiagnostics(cursor, result) {
	if (process.env.DSH_ORB_DOCK_DEBUG !== "1") return;
	if (!win || win.isDestroyed()) return;
	const displays = screen.getAllDisplays().map((display) => ({
		bounds: display.bounds,
		workArea: display.workArea,
		scaleFactor: display.scaleFactor
	}));
	console.error(`[orb-dock] ${JSON.stringify({
		electron: process.versions.electron,
		cursor,
		window: win.getBounds(),
		displays,
		docked: result.docked ?? null
	})}`);
}
function zhLocale() {
	return (app.getLocale?.() ?? process.env.LANG ?? "").toLowerCase().startsWith("zh");
}
/** Appearance seed from the host: the preferences as of helper launch. */
function readAppearanceEnv() {
	const raw = process.env.DSH_ORB_APPEARANCE;
	if (typeof raw !== "string" || raw.length > 200) return {};
	try {
		return readAppearanceMessage(JSON.parse(raw));
	} catch {
		return {};
	}
}
function themeSourceOr(value, fallback) {
	return value === "light" || value === "dark" || value === "system" ? value : fallback;
}
/** Accept only well-formed preference fields; anything else keeps the current value. */
function readAppearanceMessage(value) {
	if (typeof value !== "object" || value === null) return {};
	const record = value;
	const theme = themeSourceOr(record.theme, void 0);
	return {
		...theme === void 0 ? {} : { theme },
		...typeof record.locale === "string" && record.locale.length > 0 && record.locale.length <= 35 ? { locale: record.locale } : {}
	};
}
/**
* The UI language the ball mirrors: an explicit Host locale that names one of
* the shipped languages wins, otherwise follow the system like the web client
* falls back to its browser detection.
*/
function uiLanguage() {
	const preference = typeof appearance.locale === "string" ? appearance.locale.toLowerCase() : "";
	if (preference.startsWith("zh")) return "zh";
	if (preference.startsWith("en")) return "en";
	return zhLocale() ? "zh" : "en";
}
/** Menu and dialog copy follow the mirrored language, not the raw system locale. */
function menuZh() {
	return uiLanguage() === "zh";
}
/** Point the helper's theme at the stored preference and push the resolved state. */
function applyAppearance() {
	nativeTheme.themeSource = appearance.theme ?? "system";
	pushAppearance();
}
/** Push the idle satellite's look and balance to the page. */
function sendLassoSatellite() {
	if (!win || win.isDestroyed()) return;
	win.webContents.send("orb:lasso-satellite", {
		...chrome.lassoBall,
		balanceText: chrome.lassoBalance.text
	});
}
/** Push the multi-quota rows to the page (popover and panel card). */
function sendQuotaRows() {
	if (!win || win.isDestroyed()) return;
	win.webContents.send("orb:lasso-quota", chrome.lassoQuota);
}
/** Push the current model catalog and both selected tracks to the page. */
function sendModels() {
	if (!win || win.isDestroyed()) return;
	win.webContents.send("orb:models", {
		catalog: chrome.catalog,
		overlay: chrome.overlay,
		background: chrome.background
	});
}
function pushAppearance() {
	const payload = {
		dark: nativeTheme.shouldUseDarkColors,
		locale: uiLanguage(),
		satellite: {
			skin: chrome.lassoBall.skin,
			length: chrome.lassoBall.length,
			avatarSrc: lastAvatarSrc || DEFAULT_AVATAR
		}
	};
	if (win && !win.isDestroyed()) win.webContents.send("orb:appearance", payload);
	overlays?.appearance(payload);
}
function readChrome(value) {
	const record = value;
	return {
		overlay: selectionOr(record.overlay, chrome.overlay),
		background: selectionOr(record.background, chrome.background),
		selectionEnabled: record.selectionEnabled === true,
		lassoEnabled: record.lassoEnabled !== false,
		lassoBall: readLassoBall(record.lassoSatellite),
		lassoBalance: readLassoBalance(record.lassoBalance),
		lassoQuota: readQuotaView(record.lassoQuota),
		millifractionEnabled: record.millifractionEnabled === true,
		openMain: record.openMain === true,
		update: typeof record.update === "string" && record.update !== "" ? record.update : null,
		catalog: record.catalog ?? { groups: [] }
	};
}
function readLassoBall(value) {
	const record = value;
	const length = record?.length;
	return {
		skin: isLassoSkin(record?.skin) ? record.skin : DEFAULT_LASSO_BALL.skin,
		position: isLassoPosition(record?.position) ? record.position : DEFAULT_LASSO_BALL.position,
		length: typeof length === "number" && Number.isFinite(length) ? Math.min(LASSO_MAX_LENGTH, Math.max(LASSO_MIN_LENGTH, Math.round(length))) : DEFAULT_LASSO_BALL.length,
		balance: typeof record?.balance === "boolean" ? record.balance : DEFAULT_LASSO_BALL.balance
	};
}
function readLassoBalance(value) {
	const record = value;
	return {
		text: typeof record?.text === "string" && record.text !== "" ? record.text : null,
		state: typeof record?.state === "string" ? record.state : "unavailable"
	};
}
/** Accept only well-formed quota rows; anything else degrades to the empty view. */
function readQuotaView(value) {
	if (typeof value !== "object" || value === null) return EMPTY_QUOTA_VIEW;
	const record = value;
	if (!Array.isArray(record.rows)) return EMPTY_QUOTA_VIEW;
	const rows = [];
	for (const raw of record.rows.slice(0, 40)) {
		if (typeof raw !== "object" || raw === null) continue;
		const item = raw;
		if (typeof item.id !== "string" || item.id === "" || item.id.length > 120) continue;
		if (typeof item.label !== "string" || item.label === "" || item.label.length > 120) continue;
		const tier = item.tier === "red" || item.tier === "yellow" || item.tier === "plain" ? item.tier : "plain";
		const state = item.state === "ok" || item.state === "error" || item.state === "missing-key" || item.state === "missing-mcp" ? item.state : "error";
		rows.push({
			id: item.id,
			label: item.label,
			text: typeof item.text === "string" ? item.text.slice(0, 200) : "",
			percent: typeof item.percent === "number" && Number.isFinite(item.percent) && item.percent >= 0 ? item.percent : null,
			tier,
			state
		});
	}
	return {
		rows,
		current: typeof record.current === "string" && record.current.length <= 120 ? record.current : "",
		state: typeof record.state === "string" && record.state.length <= 20 ? record.state : "unavailable",
		refreshedAt: typeof record.refreshedAt === "string" && record.refreshedAt.length <= 64 ? record.refreshedAt : ""
	};
}
function isLassoSkin(value) {
	return typeof value === "string" && LASSO_SKINS.includes(value);
}
function isLassoPosition(value) {
	return typeof value === "string" && LASSO_POSITIONS.includes(value);
}
function selectionOr(value, fallback) {
	if (!value || typeof value.provider !== "string" || typeof value.model !== "string") return fallback;
	return value;
}
async function showMenu(window) {
	const template = contextMenuTemplate(chrome, menuZh(), {
		openMain: () => {
			write({ type: "open-main" });
		},
		openSettings: () => {
			write({ type: "open-settings" });
		},
		setOverlay: (selection) => {
			write({
				type: "set-overlay",
				selection
			});
		},
		setBackground: (selection) => {
			write({
				type: "set-background",
				selection
			});
		},
		setSelection: (enabled) => {
			write({
				type: "set-selection",
				enabled
			});
		},
		setLasso: (enabled) => {
			write({
				type: "set-lasso",
				enabled
			});
		},
		setMillifraction: (enabled) => {
			confirmMillifraction(window, enabled);
		},
		update: () => {
			write({ type: "update" });
		},
		disable: () => {
			write({ type: "disable" });
		}
	});
	Menu.buildFromTemplate(template).popup({ window });
}
/** One line for the ball's status area: the update runs in the host, the ball only narrates it. */
function updateStatusText(message, zh) {
	const version = typeof message.version === "string" ? message.version : "";
	if (message.state === "available") return zh ? `发现新版本 ${version}，右键球可更新` : `Version ${version} is available — right-click the ball to update`;
	if (message.state === "starting") return zh ? `正在更新到 ${version}…` : `Updating to ${version}…`;
	if (message.state === "done") return zh ? `已更新到 ${version}，重启 DeepSeek Harness 后生效` : `Updated to ${version} — restart DeepSeek Harness to apply it`;
	if (message.state === "deferred") return zh ? `${version} 将在退出 DeepSeek Harness 后自动安装，请退出后再重新打开` : `${version} installs once DeepSeek Harness quits — quit it, then reopen it`;
	if (message.state === "failed") return zh ? `更新失败：${updateFailureText(message.reason, true)}` : `Update failed: ${updateFailureText(message.reason, false)}`;
	return "";
}
function updateFailureText(reason, zh) {
	if (reason === "build-blocked") return zh ? "安装脚本未获授权，请在设置页允许后重试" : "install scripts need approval — allow them in settings and retry";
	if (reason === "incompatible-version") return zh ? "当前 Harness 版本与新版不兼容" : "the new version is incompatible with this Harness build";
	if (reason === "already-installed") return zh ? "当前 Harness 不允许覆盖已安装的插件，请在插件页移除后再安装新版本" : "this Harness build refuses to install over a plugin that is already installed — remove it on the Plugins page, then install the new version";
	if (typeof reason === "string" && reason !== "") return reason;
	return zh ? "未知错误" : "unknown error";
}
async function confirmMillifraction(window, enabled) {
	if (enabled === chrome.millifractionEnabled) return;
	const zh = menuZh();
	const { response } = await dialog.showMessageBox(window, {
		type: "question",
		message: zh ? "新编码只在新对话中生效。" : "The new encoding takes effect in a new conversation.",
		detail: zh ? "当前对话不变，仍可从历史记录打开。取消不写入、不新建。" : "The current conversation stays unchanged and remains in History. Cancel leaves the default and this chat as they are.",
		buttons: zh ? ["取消", "新建对话"] : ["Cancel", "Create new conversation"],
		defaultId: 1,
		cancelId: 0,
		noLink: true
	});
	if (response !== 1) return;
	write({
		type: "set-millifraction",
		enabled
	});
}
async function loadAvatar(choice) {
	const tokenId = ++avatarToken;
	if (!win) return;
	if (choice.kind === "preset") {
		lastAvatarSrc = choice.src;
		win.webContents.send("orb:avatar", choice.src);
		pushAppearance();
		return;
	}
	if (choice.kind === "default") {
		lastAvatarSrc = "";
		win.webContents.send("orb:avatar", "");
		pushAppearance();
		return;
	}
	const image = await fetchAvatar(choice.version);
	if (tokenId !== avatarToken || !win || !image) return;
	const src = `data:${image.mime};base64,${image.body.toString("base64")}`;
	lastAvatarSrc = src;
	win.webContents.send("orb:avatar", src);
	pushAppearance();
}
function fetchAvatar(version) {
	const port = Number(webPort);
	if (!Number.isInteger(port) || port <= 0 || !token) return Promise.resolve(void 0);
	return new Promise((resolve) => {
		const req = request({
			hostname: "127.0.0.1",
			port,
			path: `/.dsh-orb/avatar?v=${Math.trunc(version)}`,
			method: "GET",
			headers: { "x-dsh-orb-helper": token }
		}, (res) => {
			const chunks = [];
			let size = 0;
			res.on("data", (chunk) => {
				size += chunk.length;
				if (size > 45e5) {
					req.destroy();
					resolve(void 0);
					return;
				}
				chunks.push(chunk);
			});
			res.on("end", () => {
				if (res.statusCode !== 200) {
					resolve(void 0);
					return;
				}
				resolve({
					mime: (typeof res.headers["content-type"] === "string" ? res.headers["content-type"].split(";")[0] : "image/gif") ?? "image/gif",
					body: Buffer.concat(chunks)
				});
			});
		});
		req.setTimeout(5e3, () => {
			req.destroy();
			resolve(void 0);
		});
		req.on("error", () => resolve(void 0));
		req.end();
	});
}
const MAX_ATTACHMENT_RESPONSE_BYTES = 16777216;
function isImageRef(value) {
	if (typeof value !== "object" || value === null) return false;
	const record = value;
	if (typeof record.attachmentId !== "string" || record.attachmentId === "" || record.attachmentId.length > 120) return false;
	if (typeof record.mediaType !== "string" || record.mediaType === "") return false;
	for (const field of [
		"bytes",
		"width",
		"height"
	]) if (typeof record[field] !== "number" || !Number.isFinite(record[field]) || record[field] <= 0) return false;
	return true;
}
function fetchAttachment(ref, thumb) {
	const port = Number(webPort);
	if (!Number.isInteger(port) || port <= 0 || !token) return Promise.resolve(void 0);
	const query = new URLSearchParams({
		id: ref.attachmentId,
		mediaType: ref.mediaType,
		bytes: String(Math.trunc(ref.bytes)),
		width: String(Math.trunc(ref.width)),
		height: String(Math.trunc(ref.height)),
		...thumb ? { thumb: "1" } : {}
	});
	return new Promise((resolve) => {
		const req = request({
			hostname: "127.0.0.1",
			port,
			path: `/.dsh-orb/attachment?${query.toString()}`,
			method: "GET",
			headers: { "x-dsh-orb-helper": token }
		}, (res) => {
			const chunks = [];
			let size = 0;
			res.on("data", (chunk) => {
				size += chunk.length;
				if (size > MAX_ATTACHMENT_RESPONSE_BYTES) {
					req.destroy();
					resolve(void 0);
					return;
				}
				chunks.push(chunk);
			});
			res.on("end", () => {
				if (res.statusCode !== 200) {
					resolve(void 0);
					return;
				}
				resolve({
					mime: (typeof res.headers["content-type"] === "string" ? res.headers["content-type"].split(";")[0] : "image/png") ?? "image/png",
					body: Buffer.concat(chunks)
				});
			});
		});
		req.setTimeout(8e3, () => {
			req.destroy();
			resolve(void 0);
		});
		req.on("error", () => resolve(void 0));
		req.end();
	});
}
//#endregion
export {};
