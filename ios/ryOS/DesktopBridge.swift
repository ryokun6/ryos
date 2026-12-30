import Foundation

/// The injected `window.ryosDesktop` bridge. The web client ships a complete
/// "native shell" contract for the Electron desktop app and detects it via
/// `"ryosDesktop" in window`; the iOS shell implements the same surface over
/// WKScriptMessageHandler, so the web client hands us notification config,
/// state and show-notification requests without any changes to it.
enum DesktopBridge {
    static let injectedJavaScript = """
    (function () {
      if ('ryosDesktop' in window) return;
      var pending = new Map();
      var callbacks = new Map();
      var cbN = 0;
      function post(msg) {
        try { window.webkit.messageHandlers.ryosBridge.postMessage(msg); } catch (e) {}
      }
      function invoke(name, args, timeoutMs) {
        return new Promise(function (resolve, reject) {
          var id = 'i' + (++cbN);
          pending.set(id, { resolve: resolve, reject: reject });
          post({ kind: 'invoke', id: id, name: name, args: args });
          setTimeout(function () {
            if (pending.has(id)) { pending.delete(id); reject(new Error('bridge timeout: ' + name)); }
          }, timeoutMs || 15000);
        });
      }
      window.__ryosReply = function (payload) {
        var p = pending.get(payload && payload.id);
        if (!p) return;
        pending.delete(payload.id);
        if (payload.ok) p.resolve(payload.value);
        else p.reject(new Error(String(payload.value)));
      };
      // A notification tap can arrive before the web client subscribes (cold
      // launch); hold the room until the first open-room listener registers.
      var pendingOpenRoom = { has: false, roomId: null };
      function register(name, cb) {
        var key = name + ':' + (++cbN);
        callbacks.set(key, { name: name, cb: cb });
        if (name === 'openChatRoomFromNotification' && pendingOpenRoom.has) {
          var roomId = pendingOpenRoom.roomId;
          pendingOpenRoom = { has: false, roomId: null };
          setTimeout(function () { try { cb(roomId); } catch (e) {} }, 0);
        }
        return function () { callbacks.delete(key); };
      }
      // Device battery: seeded at document start (__ryosInitialBattery) and
      // kept current by the shell through __ryosSetBattery below. A missing
      // or unknown battery reads as level 1, charging — the Battery Status
      // API's values for a device without one.
      function normalizeBattery(level, charging, lowPowerMode) {
        level = Number(level);
        if (level !== level) level = 1;
        return {
          level: Math.min(1, Math.max(0, level)),
          charging: charging === undefined ? true : !!charging,
          lowPowerMode: !!lowPowerMode
        };
      }
      var batterySeed = window.__ryosInitialBattery || {};
      var battery = normalizeBattery(
        batterySeed.level === undefined ? 1 : batterySeed.level,
        batterySeed.charging,
        batterySeed.lowPowerMode
      );
      function batterySnapshot() {
        return { level: battery.level, charging: battery.charging, lowPowerMode: battery.lowPowerMode };
      }
      function batteryChargingTime() {
        return battery.charging && battery.level >= 1 ? 0 : Infinity;
      }
      window.ryosDesktop = {
        platform: 'ios',
        isFullscreen: function () { return invoke('isFullscreen'); },
        onFullscreenChange: function () { return function () {}; },
        toggleMaximize: function () { return invoke('toggleMaximize'); },
        openFile: function (o) { return invoke('openFile', { options: o }); },
        // A script message can't carry an ArrayBuffer, so the bytes go as
        // base64, encoded in 3-byte-aligned chunks. The user is picking a
        // location in the save sheet, so the reply can take minutes.
        saveFile: function (o) {
          var d = o && o.data;
          var bytes = !d ? new Uint8Array(0)
            : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
            : new Uint8Array(d);
          var parts = [];
          for (var i = 0; i < bytes.length; i += 24576) {
            parts.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 24576))));
          }
          return invoke('saveFile', {
            options: {
              title: (o && o.title) || '',
              defaultPath: (o && o.defaultPath) || '',
              filters: (o && o.filters) || []
            },
            data: parts.join('')
          }, 600000);
        },
        getVersion: function () { return invoke('getVersion'); },
        canShowNotifications: function () { return invoke('canShowNotifications'); },
        shouldShowNativeNotification: function () { return invoke('shouldShowNativeNotification'); },
        showNotification: function (options) { return invoke('showNotification', { options: options }); },
        // A sign-in can take minutes; the shell replies whenever the sheet closes.
        openAuthSheet: function (o) {
          return invoke('openAuthSheet', {
            url: o && o.url,
            callback: (o && (o.callback || o.callbackScheme)) || '',
            reason: (o && o.reason) || ''
          }, 600000);
        },
        onAuthPopupStatus: function (cb) { return register('authPopupStatus', cb); },
        configureChatNotifications: function (config, state) {
          return invoke('configureChatNotifications', { config: config, state: state });
        },
        updateChatNotificationState: function (state) {
          return invoke('updateChatNotificationState', { state: state });
        },
        stopChatNotifications: function () { return invoke('stopChatNotifications'); },
        onChatNotificationEvent: function (cb) { return register('chatNotificationEvent', cb); },
        onChatNotificationStatus: function (cb) { return register('chatNotificationStatus', cb); },
        onOpenChatRoomFromNotification: function (cb) {
          return register('openChatRoomFromNotification', cb);
        },
        checkForUpdates: function () { return invoke('checkForUpdates'); },
        quitAndInstall: function () { return invoke('quitAndInstall'); },
        onUpdateStatus: function () { return function () {}; },
        playHaptic: function (pattern) { return invoke('playHaptic', { pattern: pattern }); },
        setStatusBarTone: function (tone) {
          return invoke('setStatusBarTone', { tone: tone === 'dark' ? 'dark' : 'light' });
        },
        // {level 0..1, charging, lowPowerMode}; changes also fire a
        // `ryos-battery` CustomEvent (detail = the same object).
        getBattery: function () { return Promise.resolve(batterySnapshot()); },
        onBatteryChange: function (cb) { return register('batteryChange', cb); },
        // Vertical status-bar cluster extent inside the trailing side bar, in
        // CSS px, and whether the camera dot is part of the cluster: 0/false
        // wherever a vertical bar doesn't exist; on the iPhone Duo poses the
        // bar is the trailing 84pt strip in both poses (probe-confirmed
        // env right = 84 closed and open) and the extent is the cluster's
        // depth in it — 150 with camera (closed), 88 without (open). The iOS
        // shell keeps these current on pose changes via
        // __ryosSetSideStatusBarExtent below, which also fires a
        // `ryos-status-bar-extent` CustomEvent (detail = {extent, hasCamera,
        // center})
        // so listeners can react without polling.
        sideStatusBarExtent:
          (window.__ryosInitialSideStatusBar &&
            window.__ryosInitialSideStatusBar.extent) || 0,
        sideStatusBarHasCamera:
          !!(window.__ryosInitialSideStatusBar &&
            window.__ryosInitialSideStatusBar.hasCamera),
        // Centre of the status column in CSS px from the strip's screen
        // edge (~48 in the 84pt Duo strip); 0 where unknown. The side dock
        // lines up with it.
        sideStatusBarCenter:
          (window.__ryosInitialSideStatusBar &&
            window.__ryosInitialSideStatusBar.center) || 0,
      };
      window.__ryosSetSideStatusBarExtent = function (v, cam, center) {
        v = Number(v) || 0;
        cam = !!cam;
        center = Number(center) || 0;
        if (window.ryosDesktop.sideStatusBarExtent === v &&
            window.ryosDesktop.sideStatusBarHasCamera === cam &&
            window.ryosDesktop.sideStatusBarCenter === center) return;
        window.ryosDesktop.sideStatusBarExtent = v;
        window.ryosDesktop.sideStatusBarHasCamera = cam;
        window.ryosDesktop.sideStatusBarCenter = center;
        try {
          window.dispatchEvent(new CustomEvent('ryos-status-bar-extent', {
            detail: { extent: v, hasCamera: cam, center: center }
          }));
        } catch (e) {}
      };
      // WKWebView has no navigator.getBattery; back one with the shell's
      // values so the web client's Battery Status API code works unchanged.
      // A page that already has one keeps it.
      var batteryManager = null;
      function makeBatteryManager() {
        var manager = null;
        try { manager = new EventTarget(); } catch (e) {}
        if (!manager) {
          var listeners = [];
          manager = {
            addEventListener: function (type, fn) {
              if (!fn) return;
              for (var i = 0; i < listeners.length; i++) {
                if (listeners[i].type === type && listeners[i].fn === fn) return;
              }
              listeners.push({ type: type, fn: fn });
            },
            removeEventListener: function (type, fn) {
              listeners = listeners.filter(function (l) { return !(l.type === type && l.fn === fn); });
            },
            dispatchEvent: function (event) {
              listeners.slice().forEach(function (l) {
                if (l.type !== event.type) return;
                try {
                  if (typeof l.fn === 'function') l.fn.call(manager, event);
                  else if (typeof l.fn.handleEvent === 'function') l.fn.handleEvent(event);
                } catch (e) {}
              });
              return true;
            }
          };
        }
        var getters = {
          level: function () { return battery.level; },
          charging: function () { return battery.charging; },
          chargingTime: batteryChargingTime,
          dischargingTime: function () { return Infinity; }
        };
        Object.keys(getters).forEach(function (key) {
          Object.defineProperty(manager, key, { enumerable: true, get: getters[key] });
        });
        manager.onlevelchange = null;
        manager.onchargingchange = null;
        manager.onchargingtimechange = null;
        manager.ondischargingtimechange = null;
        return manager;
      }
      function fireBatteryEvent(type) {
        if (!batteryManager) return;
        var event;
        try { event = new Event(type); } catch (e) { event = { type: type, target: batteryManager }; }
        try { batteryManager.dispatchEvent(event); } catch (e) {}
        var handler = batteryManager['on' + type];
        if (typeof handler === 'function') {
          try { handler.call(batteryManager, event); } catch (e) {}
        }
      }
      var nav = window.navigator;
      if (nav && !('getBattery' in nav)) {
        try {
          var manager = makeBatteryManager();
          Object.defineProperty(nav, 'getBattery', {
            configurable: true,
            writable: true,
            value: function getBattery() { return Promise.resolve(manager); }
          });
          batteryManager = manager;
        } catch (e) {}
      }
      window.__ryosSetBattery = function (level, charging, lowPowerMode) {
        var next = normalizeBattery(level, charging, lowPowerMode);
        var prev = battery;
        if (next.level === prev.level && next.charging === prev.charging &&
            next.lowPowerMode === prev.lowPowerMode) return;
        var prevChargingTime = batteryChargingTime();
        battery = next;
        if (next.level !== prev.level) fireBatteryEvent('levelchange');
        if (next.charging !== prev.charging) fireBatteryEvent('chargingchange');
        if (batteryChargingTime() !== prevChargingTime) fireBatteryEvent('chargingtimechange');
        callbacks.forEach(function (entry) {
          if (entry.name === 'batteryChange') {
            try { entry.cb(batterySnapshot()); } catch (e) {}
          }
        });
        try {
          window.dispatchEvent(new CustomEvent('ryos-battery', { detail: batterySnapshot() }));
        } catch (e) {}
      };
      window.__ryosEmitOpenRoom = function (roomId) {
        var delivered = false;
        callbacks.forEach(function (entry) {
          if (entry.name === 'openChatRoomFromNotification') {
            delivered = true;
            try { entry.cb(roomId); } catch (e) {}
          }
        });
        if (!delivered) pendingOpenRoom = { has: true, roomId: roomId };
      };
      window.__ryosEmitAuthPopupStatus = function (status) {
        callbacks.forEach(function (entry) {
          if (entry.name === 'authPopupStatus') {
            try { entry.cb(status); } catch (e) {}
          }
        });
      };
      window.__ryosBootPainted = function () { return bootPainted; };
      var bootPainted = false;
      function reportBoot() {
        if (bootPainted) return;
        bootPainted = true;
        post({ kind: 'boot-finished' });
      }
      if (document.readyState === 'complete') setTimeout(reportBoot, 300);
      else window.addEventListener('load', function () { setTimeout(reportBoot, 300); });
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) post({ kind: 'app-active' });
      });
    })();
    """
}

// Runs in an isolated content world in the main frame. No event logging,
// clipboard access, bridge methods callable by the page, or text mirroring.
extension DesktopBridge {
    static let tabletopScript = #"""
    (() => {
      let cursor, pressed, hover, editing, oldMode, lastClick, lastTime, clicks;
      let x, y, menuStyle, dateTimer;
      const field = node => node?.isContentEditable || node?.matches?.(
        'textarea, input:not([type]), input:is([type=text],[type=email],[type=search],[type=url],[type=tel],[type=number])');
      function restore() {
        if (!editing) return;
        if (editing.inputMode === 'none') {
          if (oldMode == null) editing.removeAttribute('inputmode');
          else editing.setAttribute('inputmode', oldMode);
        }
        editing = null;
      }
      function prepare(node) {
        if (node === editing) return;
        restore();
        if (!field(node)) return;
        editing = node;
        oldMode = node.getAttribute('inputmode');
        node.inputMode = 'none';
      }
      const focus = e => prepare(e.target);
      const touch = e => {
        if (field(e.target)) prepare(e.target);
      };
      function position() {
        x = Math.max(0, Math.min(innerWidth - 1, x));
        y = Math.max(0, Math.min(innerHeight - 1, y));
        cursor.style.transform = `translate(${x}px,${y}px)`;
      }
      const theme = () => {
        const {osTheme,osColorScheme,osAquaMaterial} = document.documentElement.dataset;
        window.webkit.messageHandlers.tabletopTheme.postMessage([osTheme || 'macosx',osColorScheme || 'light',osAquaMaterial || '']);
      };
      const observer = new MutationObserver(theme);
      function inset(right) {
        document.documentElement.style.setProperty('--tabletop-pill', `${right}px`);
      }
      // Use the existing ScrollableMenuWrapper: only its titles pan, with
      // the phone menu’s 24pt fade on edges where more items are available.
      function fadeMenus() {
        const strip = document.querySelector('.mac-top-menubar > div:first-child');
        if (!strip) return;
        const start = strip.scrollLeft > 1;
        const end = strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1;
        const mask = start || end ? `linear-gradient(to right,${start ? 'transparent,black 24px' : 'black'},${end ? 'black calc(100% - 24px),transparent' : 'black'})` : 'none';
        if (strip.style.maskImage !== mask) strip.style.maskImage = mask;
      }
      const menuSize = new ResizeObserver(fadeMenus);
      let observedStrip;
      function watchMenu() {
        const strip = document.querySelector('.mac-top-menubar > div:first-child');
        if (observedStrip === strip) return;
        menuSize.disconnect();
        observedStrip = strip;
        if (strip) {
          menuSize.observe(strip);
          if (strip.firstElementChild) menuSize.observe(strip.firstElementChild);
        }
      }
      const menus = new MutationObserver(watchMenu);
      function enable(scale, right) {
        inset(right);
        if (cursor) return;
        // The resized layout no longer passes the web client's upright
        // aspect-ratio test. Reuse its menu, in desktop CSS coordinates.
        menuStyle = document.createElement('style');
        menuStyle.textContent = `
          .mac-top-menubar {
            --menubar-safe-top: calc(${48 / scale}px - var(--os-metrics-menubar-height, 25px) / 2) !important;
            right:0 !important;
            padding-right: var(--tabletop-pill) !important;
          }
          .desktop-background > .items-start.pt-2 {
            --menubar-safe-top:0px;
            padding-top:${11 / scale}px !important;
            padding-right:var(--tabletop-pill) !important;
          }
          .mac-top-menubar > div:first-child {
            flex:1 1 0; overflow-x:auto; overflow-y:hidden; scrollbar-width:none;
            overscroll-behavior-x:contain; touch-action:pan-x; min-width:0; zoom:${1 / scale};
          }
          .mac-top-menubar > div:first-child [role=menubar] {min-width:max-content}
          .mac-top-menubar [role=menuitem] {padding-inline:6px !important; touch-action:pan-x}
          .mac-top-menubar .menubar-status-controls {flex-shrink:0; margin-left:4px; padding-right:0 !important}
          .mac-top-menubar .menubar-status-controls > [role=presentation].whitespace-nowrap {order:99; margin:0 !important; padding-right:0 !important}
          .mac-top-menubar .menubar-status-controls > [role=presentation].whitespace-nowrap {
            font-size:0 !important;
          }
          .mac-top-menubar .menubar-status-controls > [role=presentation].whitespace-nowrap::after {
            content:var(--tabletop-day);font-size:${13 / scale}px;
          }
        `;
        const day = () => {
          const date = new Date().toLocaleDateString(document.documentElement.lang || undefined, {month:'short',day:'numeric'});
          document.documentElement.style.setProperty('--tabletop-day',JSON.stringify(date));
        };
        document.addEventListener('scroll',fadeMenus,true);
        menus.observe(document.body,{childList:true,subtree:true});
        watchMenu();
        day();
        dateTimer = setInterval(day,60000);
        document.head.append(menuStyle);
        observer.observe(document.documentElement,{attributeFilter:['data-os-theme','data-os-color-scheme','data-os-aqua-material']});
        theme();
        cursor = document.createElement('div');
        cursor.style.cssText = 'position:fixed;top:0;left:0;pointer-events:none;z-index:2147483647;filter:drop-shadow(0 1px 2px #0006)';
        cursor.setAttribute('aria-hidden','true');
        cursor.innerHTML = `<svg width="${18 / scale}" height="${23 / scale}" viewBox="0 0 22 28"><path d="M1 1L1 23L6 18L10 27L15 25L11 16L20 16Z" stroke="white" stroke-width="1.6" stroke-linejoin="round" fill="black"/></svg>`;
        document.documentElement.append(cursor);
        x = innerWidth / 2; y = innerHeight / 2;
        position();
        addEventListener('resize', position);
        addEventListener('focus', focus, true);
        addEventListener('pointerdown', touch, true);
        addEventListener('blur', restore, true);
        prepare(document.activeElement);
      }
      function disable() {
        if (!cursor) return;
        if (pressed) pointer('up');
        removeEventListener('resize', position);
        removeEventListener('focus', focus, true);
        removeEventListener('pointerdown', touch, true);
        removeEventListener('blur', restore, true);
        restore();
        observer.disconnect();
        menus.disconnect();
        menuSize.disconnect();
        observedStrip = null;
        document.removeEventListener('scroll',fadeMenus,true);
        document.querySelector('.mac-top-menubar > div:first-child')?.style.removeProperty('mask-image');
        document.documentElement.style.removeProperty('--tabletop-pill');
        menuStyle.remove();
        clearInterval(dateTimer);
        document.documentElement.style.removeProperty('--tabletop-day');
        cursor.remove();
        cursor = hover = lastClick = null;
      }
      function pointer(action, dx = 0, dy = 0) {
        if (!cursor) return;
        if (action === 'move') { x += dx; y += dy; position(); }
        const target = document.elementFromPoint(x,y) || document.body;
        const opts = {view:window, bubbles:true, cancelable:true, clientX:x, clientY:y,
                      pointerType:'mouse', pointerId:1, isPrimary:true};
        const send = (node, name, detail = 0) => {
          const init = {...opts, buttons:pressed ? 1 : 0, detail};
          return node.dispatchEvent(name.startsWith('pointer') ? new PointerEvent(name,init) : new MouseEvent(name,init));
        };
        if (action === 'scroll') {
          for (let n = target; n; n = n.parentElement) {
            const style = getComputedStyle(n);
            if ((dy && n.scrollHeight > n.clientHeight && /auto|scroll/.test(style.overflowY)) ||
                (dx && n.scrollWidth > n.clientWidth && /auto|scroll/.test(style.overflowX))) {
              const left = n.scrollLeft, top = n.scrollTop;
              const handled = !target.dispatchEvent(new WheelEvent('wheel',{...opts, deltaX:-dx, deltaY:-dy}));
              if (!handled && n.scrollLeft === left && n.scrollTop === top) n.scrollBy(-dx,-dy);
              break;
            }
          }
          return;
        }
        if (action === 'move') {
          if (hover !== target) {
            if (hover) { send(hover,'pointerout'); send(hover,'mouseout'); }
            hover = target;
            send(target,'pointerover'); send(target,'mouseover');
          }
          send(target,'pointermove'); send(target,'mousemove');
        }
        if (action === 'click' || action === 'down') {
          const now = performance.now();
          clicks = lastClick === target && now - lastTime < 500 ? 2 : 1;
          pressed = true;
          const canFocus = send(target,'pointerdown');
          if (send(target,'mousedown',clicks) && canFocus) {
            const input = target.closest('input,textarea,[contenteditable=true]');
            input?.focus();
          }
          if (action === 'click') {
            lastTime = now; lastClick = clicks === 1 ? target : null;
          }
        }
        if (action === 'click' || action === 'up') {
          pressed = false;
          send(target,'pointerup'); send(target,'mouseup',clicks);
          if (action === 'click') {
            send(target,'click',clicks);
            if (clicks === 2) send(target,'dblclick',2);
          }
        }
      }
      function type(key, shiftKey, metaKey, altKey, ctrlKey) {
        const node = document.activeElement;
        if (!cursor || !node || node.matches('input[type=password]')) return;
        const letter = key.toLowerCase();
        const code = /^[a-z]$/.test(letter) ? 'Key' + key.toUpperCase() :
                     /^\d$/.test(key) ? 'Digit' + key : key === ' ' ? 'Space' : key;
        const event = name => new KeyboardEvent(name,{key,code,shiftKey,metaKey,altKey,ctrlKey,bubbles:true,cancelable:true});
        if (node.dispatchEvent(event('keydown')) && field(node) && node === document.activeElement) {
          const edit = (name,text) => document.execCommand(name,false,text);
          if ((metaKey || ctrlKey) && letter === 'a') edit('selectAll');
          else if ((metaKey || ctrlKey) && letter === 'z') edit(shiftKey ? 'redo' : 'undo');
          else if (key.startsWith('Arrow')) {
            const back = /Left|Up/.test(key), vertical = /Up|Down/.test(key);
            const unit = metaKey ? (vertical ? 'documentboundary' : 'lineboundary') :
                         vertical ? 'line' : altKey ? 'word' : 'character';
            if (node.selectionStart != null) {
              const start = node.selectionStart, end = node.selectionEnd;
              const reverse = node.selectionDirection === 'backward';
              const anchor = reverse ? end : start;
              let p = reverse ? start : end;
              const value = node.value;
              if (vertical && !metaKey) {
                const prefix = value.slice(0,p), line = prefix.lastIndexOf('\n')+1;
                const next = value.indexOf('\n',p)+1;
                const dest = back ? value.slice(0,Math.max(0,line-1)).lastIndexOf('\n')+1 : next;
                p = back && !line ? 0 : !back && !next ? value.length : Math.min(dest + p-line, dest + value.slice(dest).split('\n')[0].length);
              } else if (metaKey) p = back ? 0 : value.length;
              else if (altKey) p += back ? -value.slice(0,p).match(/\S*\s*$/)[0].length : value.slice(p).match(/^\s*\S*/)[0].length;
              else if (start !== end && !shiftKey) p = back ? start : end;
              else p += back ? -1 : 1;
              p = Math.max(0,Math.min(value.length,p));
              if (shiftKey) node.setSelectionRange(Math.min(anchor,p),Math.max(anchor,p),p < anchor ? 'backward' : 'forward');
              else node.setSelectionRange(p,p);
            } else getSelection()?.modify(shiftKey ? 'extend' : 'move',back ? 'backward' : 'forward',unit);
          } else if (!metaKey && !ctrlKey) {
            if (key === 'Backspace') edit('delete');
            else if (key === 'Enter') {
              if (node.matches('input')) node.form?.requestSubmit();
              else if (node.isContentEditable) edit(shiftKey ? 'insertLineBreak' : 'insertParagraph');
              else edit('insertText','\n');
            } else if (key === 'Tab') edit('insertText','\t');
            else if (key.length === 1) edit('insertText',key);
          }
        }
        node.dispatchEvent(event('keyup'));
      }
      function system(on) {
        if (on) {
          removeEventListener('focus', focus, true);
          removeEventListener('pointerdown', touch, true);
          const input = editing;
          restore();
          if (input) { input.blur(); input.focus(); }
        } else {
          addEventListener('focus', focus, true);
          addEventListener('pointerdown', touch, true);
          const node = document.activeElement;
          if (field(node)) {
            // A synchronous blur/focus pair is coalesced by WebKit, leaving
            // the previous iOS keyboard on top of the deck. End that session
            // before restoring the same field and its insertion point.
            const start = node.selectionStart, end = node.selectionEnd;
            node.blur();
            setTimeout(() => {
              if (!cursor || !node.isConnected || document.activeElement !== document.body) return;
              prepare(node);
              node.focus({preventScroll:true});
              if (start != null) node.setSelectionRange(start,end);
            }, 300);
          }
        }
      }
      window.tabletop = {enable,inset,disable,pointer,type,system};
    })();
    """#
}
