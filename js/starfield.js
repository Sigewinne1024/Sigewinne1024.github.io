/*
 * starfield.js —— 零依赖的 Canvas 三维星图引擎
 * ------------------------------------------------------------
 * 背景是真实星空（数据在 js/sky-data.js）：
 *   · 5044 颗 6 等以上的真实恒星，按星等和色指数画
 *   · 89 个真实星座的连线
 *   · 按真实银河轮廓撒出的柔光点 + 几个著名的深空天体
 * 前景是十二个图标（数据在 js/profile-data.js），贴在球面上，可以点。
 *
 * 思路很简单：
 *   1. 把每颗星、每条线、每个图标都存成单位球面上的三维向量 (x, y, z)
 *   2. 每帧按 yaw（左右）/ pitch（上下）把整个球转一下
 *   3. 用透视投影把三维点压到屏幕上：离相机越近越大
 *   4. 相机在球外，所以只能看到朝向我们的半球；背面的星画得很淡
 *
 * 对外接口：
 *   new StarSky(canvas, nodes)
 *   sky.start()            开始渲染循环
 *   sky.focusOn(id)        把视角转到某个图标（带动画）
 *   sky.lookAt(id)         同上，但瞬间到位
 *   sky.lookAtSky(ra, dec) 直接看向天球上的某个位置（度）
 *   sky.resetView()        恢复默认视角
 *   sky.pick(x, y)         屏幕坐标 → 图标 id（没点中返回 null）
 *   sky.onPick = fn(id)    点击回调
 *   sky.onHover = fn(id, clientX, clientY)
 *   sky.activeId / sky.autoRotate / sky.offsetXTarget / sky.offsetYTarget
 */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;
  var DEG = Math.PI / 180;

  // 几个著名的深空天体（赤经、赤纬用"度"），画成柔和的色块
  var DEEP_SKY = [
    { name: 'M42 猎户座大星云', ra: 83.82, dec: -5.39, r: 0.1, color: [255, 122, 172], alpha: 0.3 },
    { name: 'M31 仙女座星系', ra: 10.68, dec: 41.27, r: 0.13, color: [255, 216, 166], alpha: 0.24 },
    { name: '大麦哲伦云', ra: 80.89, dec: -69.76, r: 0.22, color: [150, 182, 255], alpha: 0.24 },
    { name: '小麦哲伦云', ra: 13.16, dec: -72.8, r: 0.14, color: [150, 182, 255], alpha: 0.2 },
    { name: '船底座星云', ra: 161.26, dec: -59.68, r: 0.14, color: [255, 142, 162], alpha: 0.2 },
    { name: 'M8 礁湖星云', ra: 270.9, dec: -24.4, r: 0.1, color: [255, 132, 162], alpha: 0.2 },
    { name: '北美星云', ra: 314.7, dec: 44.3, r: 0.12, color: [255, 122, 152], alpha: 0.16 },
    { name: 'M33 三角座星系', ra: 23.46, dec: 30.66, r: 0.08, color: [190, 202, 255], alpha: 0.18 }
  ];

  /* ---------- 小工具 ---------- */

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 赤经（度）、赤纬（度）→ 单位向量
  // 注意：相机在球外侧看，赤经方向要取反，否则整个星空会左右镜像
  function vecFromDeg(raDeg, decDeg) {
    var ra = -raDeg * DEG;
    var dec = decDeg * DEG;
    var cd = Math.cos(dec);
    return [cd * Math.cos(ra), Math.sin(dec), cd * Math.sin(ra)];
  }

  function normalize(v) {
    var l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }

  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function easeInOut(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function distToSegment(px, py, ax, ay, bx, by) {
    var dx = bx - ax;
    var dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = clamp(t, 0, 1);
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
  }

  // 射线法：点是否在多边形内
  function pointInPoly(px, py, pts) {
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i].x;
      var yi = pts[i].y;
      var xj = pts[j].x;
      var yj = pts[j].y;
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // 色指数 B-V → 颜色：负数偏蓝，正数偏橙红
  function bvColor(bv) {
    if (bv < -0.05) return '#a9c8ff';
    if (bv < 0.25) return '#cfe0ff';
    if (bv < 0.55) return '#ffffff';
    if (bv < 0.85) return '#fff4dc';
    if (bv < 1.2) return '#ffe2b4';
    return '#ffc98f';
  }

  /* ---------- 引擎 ---------- */

  function StarSky(canvas, nodes, options) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.items = nodes;
    this.opts = Object.assign({ seed: 20261207 }, options || {});

    // 视角状态
    this.yaw = 0; // 绕竖直轴旋转
    this.pitch = 0; // 绕水平轴旋转
    this.dist = 2.7; // 相机到球心的距离，越小越近
    this.vYaw = 0; // 惯性速度
    this.vPitch = 0;
    this.anim = null; // 飞行动画

    this.defaults = { dist: 2.7 };
    this.minDist = 1.6;
    this.maxDist = 5;

    this.offsetX = 0; // 球心水平偏移（给右侧窗口让位）
    this.offsetXTarget = 0;
    this.offsetY = 0; // 球心竖直偏移（小屏上给下方窗口让位）
    this.offsetYTarget = 0;

    this.hoverId = null;
    this.activeId = null;
    this.dragging = false;
    this.autoRotate = true;
    this.idleDelay = 2600; // 停手多久后恢复自动旋转（毫秒）
    this.lastInput = 0;
    this.labelRects = [];

    this.onPick = null;
    this.onHover = null;

    this._buildScene();
    this._bindEvents();
    this.resize();

    this._frame = this._frame.bind(this);
  }

  /* ---------- 搭建场景 ---------- */

  StarSky.prototype._buildScene = function () {
    var rnd = mulberry32(this.opts.seed);
    var self = this;
    var SKY = global.SKY_DATA || { stars: [], lines: [], mw: [] };

    // 1) 图标：把二维图形贴到球面上
    this.items.forEach(function (c) {
      // lon/lat 的含义和星空一致：lon 就是赤经（度），lat 就是赤纬
      var center = vecFromDeg(c.lon || 0, c.lat || 0);
      c.center = center;

      // 图案所在位置的"右"和"上"两个方向（切平面）
      var up = normalize([0, 1, 0].map(function (v, i) {
        return v - center[i] * center[1];
      }));
      var right = cross(up, center);
      var size = c.size || 0.19;

      c.vecs = c.shape.points.map(function (p) {
        return normalize([
          center[0] + (p[0] * right[0] + p[1] * up[0]) * size,
          center[1] + (p[0] * right[1] + p[1] * up[1]) * size,
          center[2] + (p[0] * right[2] + p[1] * up[2]) * size
        ]);
      });
      c.mags = c.shape.points.map(function (p) {
        return p.length > 2 ? p[2] : 3;
      });
      c.lineVecs = c.shape.lines.map(function (pair) {
        return [c.vecs[pair[0]], c.vecs[pair[1]]];
      });
      c.fills = c.shape.fills || [];
      c._proj = [];
    });

    // 2) 真实恒星：星等决定大小和亮度，色指数决定颜色
    this.stars = SKY.stars.map(function (s) {
      var mag = s[2];
      return {
        v: vecFromDeg(s[0], s[1]),
        size: clamp((7.0 - mag) * 0.44, 0.7, 3.6),
        alpha: clamp((7.4 - mag) / 4.4, 0.3, 1),
        color: bvColor(s[3]),
        phase: rnd() * TAU,
        speed: 0.6 + rnd() * 2
      };
    });

    // 3) 真实星座连线
    this.lines = SKY.lines.map(function (line) {
      return line.map(function (p) {
        return vecFromDeg(p[0], p[1]);
      });
    });

    // 4) 银河：按真实轮廓撒出的柔光点，层次越深越亮
    this.mw = SKY.mw.map(function (p) {
      return { v: vecFromDeg(p[0], p[1]), depth: p[2] };
    });

    // 5) 深空天体
    this.nebulae = DEEP_SKY.map(function (d) {
      return { v: vecFromDeg(d.ra, d.dec), r: d.r, color: d.color, alpha: d.alpha };
    });

    // 6) 赤经赤纬网
    this.graticule = [];
    var ra, dec, pts;
    for (dec = -60; dec <= 60; dec += 30) {
      pts = [];
      for (ra = 0; ra <= 360.001; ra += 5) pts.push(vecFromDeg(ra, dec));
      this.graticule.push({ pts: pts, alpha: dec === 0 ? 0.1 : 0.05, width: 1 });
    }
    for (ra = 0; ra < 360; ra += 30) {
      pts = [];
      for (dec = -80; dec <= 80.001; dec += 5) pts.push(vecFromDeg(ra, dec));
      this.graticule.push({ pts: pts, alpha: 0.035, width: 1 });
    }

    // 7) 预先渲染一张柔光贴图，画亮星时直接贴图，比每帧算渐变快得多
    var glow = document.createElement('canvas');
    glow.width = glow.height = 64;
    var gctx = glow.getContext('2d');
    var grad = gctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.18, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    gctx.fillStyle = grad;
    gctx.fillRect(0, 0, 64, 64);
    this.glowSprite = glow;

    // 银河用的柔光贴图：更软、边缘更淡
    var soft = document.createElement('canvas');
    soft.width = soft.height = 96;
    var sctx = soft.getContext('2d');
    var sg = sctx.createRadialGradient(48, 48, 0, 48, 48, 48);
    sg.addColorStop(0, 'rgba(190,205,255,0.9)');
    sg.addColorStop(0.35, 'rgba(170,190,255,0.42)');
    sg.addColorStop(0.7, 'rgba(150,175,255,0.12)');
    sg.addColorStop(1, 'rgba(150,175,255,0)');
    sctx.fillStyle = sg;
    sctx.fillRect(0, 0, 96, 96);
    this.softSprite = soft;

    this._sprites = {};
    this._makeSprite = function (color) {
      if (self._sprites[color]) return self._sprites[color];
      var c = document.createElement('canvas');
      c.width = c.height = 64;
      var x = c.getContext('2d');
      var g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, color);
      g.addColorStop(0.2, color);
      g.addColorStop(0.5, 'rgba(255,255,255,0.16)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g;
      x.fillRect(0, 0, 64, 64);
      self._sprites[color] = c;
      return c;
    };
  };

  /* ---------- 尺寸 ---------- */

  StarSky.prototype.resize = function () {
    var rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(global.devicePixelRatio || 1, 2);
    this.w = rect.width || global.innerWidth;
    this.h = rect.height || global.innerHeight;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.focal = Math.min(this.w, this.h) * 0.92;
    this._updateCenter();
  };

  StarSky.prototype._updateCenter = function () {
    this.cx = this.w / 2 + this.offsetX;
    this.cy = this.h * 0.47 + this.offsetY;
  };

  /* ---------- 交互 ---------- */

  StarSky.prototype._bindEvents = function () {
    var self = this;
    var cv = this.canvas;
    var pointers = new Map();
    var dragging = false;
    var moved = 0;
    var lastX = 0;
    var lastY = 0;
    var pinch = null;

    function pinchDist() {
      var p = Array.from(pointers.values());
      return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
    }

    function localPos(e) {
      var r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    cv.addEventListener('pointerdown', function (e) {
      cv.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      self.anim = null;
      self.lastInput = performance.now();
      if (pointers.size === 1) {
        dragging = true;
        self.dragging = true;
        moved = 0;
        lastX = e.clientX;
        lastY = e.clientY;
        self.vYaw = self.vPitch = 0;
        cv.style.cursor = 'grabbing';
      } else if (pointers.size === 2) {
        dragging = false;
        self.dragging = false;
        pinch = { d: pinchDist(), dist: self.dist };
      }
    });

    cv.addEventListener('pointermove', function (e) {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2 && pinch) {
        self._setDist(pinch.dist * (pinch.d / pinchDist()));
        self.lastInput = performance.now();
        return;
      }

      if (dragging) {
        var dx = e.clientX - lastX;
        var dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        moved += Math.abs(dx) + Math.abs(dy);
        var s = 3.2 / Math.min(self.w, self.h);
        self.yaw += dx * s;
        self.pitch = clamp(self.pitch + dy * s, -1.45, 1.45);
        self.vYaw = clamp(dx * s, -0.12, 0.12);
        self.vPitch = clamp(dy * s, -0.12, 0.12);
        self.lastInput = performance.now();
        return;
      }

      // 没在拖拽：做悬停检测
      var p = localPos(e);
      var id = self.pick(p.x, p.y);
      if (id !== self.hoverId) {
        self.hoverId = id;
        cv.style.cursor = id ? 'pointer' : 'grab';
        if (self.onHover) self.onHover(id, e.clientX, e.clientY);
      } else if (id && self.onHover) {
        self.onHover(id, e.clientX, e.clientY);
      }
    });

    function onUp(e) {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (dragging && pointers.size === 0) {
        dragging = false;
        self.dragging = false;
        cv.style.cursor = self.hoverId ? 'pointer' : 'grab';
        if (moved < 6) {
          var p = localPos(e);
          var id = self.pick(p.x, p.y);
          self.vYaw = self.vPitch = 0;
          if (id && self.onPick) self.onPick(id);
        }
      }
      self.lastInput = performance.now();
    }

    cv.addEventListener('pointerup', onUp);
    cv.addEventListener('pointercancel', onUp);

    cv.addEventListener('pointerleave', function () {
      if (self.hoverId) {
        self.hoverId = null;
        if (self.onHover) self.onHover(null, 0, 0);
      }
    });

    cv.addEventListener(
      'wheel',
      function (e) {
        e.preventDefault();
        self.anim = null;
        self._setDist(self.dist * Math.exp(e.deltaY * 0.0012));
        self.lastInput = performance.now();
      },
      { passive: false }
    );

    cv.addEventListener('keydown', function (e) {
      var step = 0.14;
      var handled = true;
      if (e.key === 'ArrowLeft') self.yaw -= step;
      else if (e.key === 'ArrowRight') self.yaw += step;
      else if (e.key === 'ArrowUp') self.pitch = clamp(self.pitch - step * 0.8, -1.45, 1.45);
      else if (e.key === 'ArrowDown') self.pitch = clamp(self.pitch + step * 0.8, -1.45, 1.45);
      else if (e.key === '+' || e.key === '=') self._setDist(self.dist * 0.9);
      else if (e.key === '-' || e.key === '_') self._setDist(self.dist * 1.1);
      else handled = false;
      if (handled) {
        self.anim = null;
        self.vYaw = self.vPitch = 0;
        self.lastInput = performance.now();
        e.preventDefault();
      }
    });

    global.addEventListener('resize', function () {
      self.resize();
    });
  };

  StarSky.prototype._setDist = function (d) {
    this.dist = clamp(d, this.minDist, this.maxDist);
  };

  /* ---------- 视角控制 ---------- */

  StarSky.prototype._targetAngles = function (id) {
    var c = this.items.find(function (x) {
      return x.id === id;
    });
    if (!c) return null;
    var d = c.center;
    var yaw = Math.atan2(-d[0], d[2]);
    var z1 = -d[0] * Math.sin(yaw) + d[2] * Math.cos(yaw);
    return { yaw: yaw, pitch: Math.atan2(d[1], z1) };
  };

  StarSky.prototype.lookAt = function (id) {
    var t = this._targetAngles(id);
    if (!t) return;
    this.anim = null;
    this.yaw = t.yaw;
    this.pitch = t.pitch;
    this.vYaw = this.vPitch = 0;
  };

  // 直接看向天球上的某个位置（赤经、赤纬用"度"）
  StarSky.prototype.lookAtSky = function (raDeg, decDeg) {
    var d = vecFromDeg(raDeg, decDeg);
    this.anim = null;
    this.yaw = Math.atan2(-d[0], d[2]);
    var z1 = -d[0] * Math.sin(this.yaw) + d[2] * Math.cos(this.yaw);
    this.pitch = Math.atan2(d[1], z1);
    this.vYaw = this.vPitch = 0;
  };

  StarSky.prototype.focusOn = function (id, options) {
    var t = this._targetAngles(id);
    if (!t) return;
    options = options || {};
    var from = { yaw: this.yaw, pitch: this.pitch, dist: this.dist };
    // 走最短的那一侧转过去
    var dy = (t.yaw - from.yaw) % TAU;
    if (dy > Math.PI) dy -= TAU;
    if (dy < -Math.PI) dy += TAU;
    this.anim = {
      start: performance.now(),
      duration: options.duration || 900,
      from: from,
      to: { yaw: from.yaw + dy, pitch: t.pitch, dist: options.dist || this.dist }
    };
    this.vYaw = this.vPitch = 0;
    this.lastInput = performance.now();
  };

  StarSky.prototype.zoomTo = function (dist, duration) {
    this.anim = {
      start: performance.now(),
      duration: duration || 700,
      from: { yaw: this.yaw, pitch: this.pitch, dist: this.dist },
      to: { yaw: this.yaw, pitch: this.pitch, dist: clamp(dist, this.minDist, this.maxDist) }
    };
    this.vYaw = this.vPitch = 0;
  };

  StarSky.prototype.resetView = function () {
    var from = { yaw: this.yaw, pitch: this.pitch, dist: this.dist };
    var dy = (0 - from.yaw) % TAU;
    if (dy > Math.PI) dy -= TAU;
    if (dy < -Math.PI) dy += TAU;
    this.anim = {
      start: performance.now(),
      duration: 700,
      from: from,
      to: { yaw: from.yaw + dy, pitch: 0, dist: this.defaults.dist }
    };
    this.vYaw = this.vPitch = 0;
  };

  /* ---------- 拾取 ---------- */

  StarSky.prototype.pick = function (mx, my) {
    var i, r;
    for (i = 0; i < this.labelRects.length; i++) {
      r = this.labelRects[i];
      if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) return r.id;
    }

    var best = null;
    var bestD = Infinity;
    for (i = 0; i < this.items.length; i++) {
      var c = this.items[i];
      if (!c._facing) continue;
      var pts = c._proj;
      var k;
      for (k = 0; k < pts.length; k++) {
        if (!pts[k]) continue;
        var d = Math.hypot(mx - pts[k].x, my - pts[k].y);
        if (d < 16 && d < bestD) {
          best = c.id;
          bestD = d;
        }
      }
      for (k = 0; k < c.lineVecs.length; k++) {
        var a = pts[c.shape.lines[k][0]];
        var b = pts[c.shape.lines[k][1]];
        if (!a || !b) continue;
        var dl = distToSegment(mx, my, a.x, a.y, b.x, b.y);
        if (dl < 9 && dl < bestD) {
          best = c.id;
          bestD = dl;
        }
      }
      // 点在图案内部也算点中
      for (k = 0; k < c.fills.length; k++) {
        var poly = c.fills[k];
        var inside = true;
        for (var m = 0; m < poly.length; m++) {
          if (!pts[poly[m]]) {
            inside = false;
            break;
          }
        }
        if (inside && pointInPoly(mx, my, poly.map(function (idx) {
          return pts[idx];
        }))) {
          return c.id;
        }
      }
    }
    return best;
  };

  /* ---------- 每帧更新 ---------- */

  StarSky.prototype.start = function () {
    if (this.raf) return;
    this.lastNow = performance.now();
    this.raf = requestAnimationFrame(this._frame);
  };

  StarSky.prototype._frame = function (now) {
    this.raf = requestAnimationFrame(this._frame);
    var dt = Math.min(50, now - (this.lastNow || now));
    this.lastNow = now;
    this._update(now, dt);
    this._draw(now);
  };

  StarSky.prototype._update = function (now, dt) {
    var f = dt / 16; // 归一化到 60fps 的一帧

    if (this.anim) {
      var t = (now - this.anim.start) / this.anim.duration;
      if (t >= 1) {
        this.yaw = this.anim.to.yaw;
        this.pitch = this.anim.to.pitch;
        this.dist = this.anim.to.dist;
        this.anim = null;
      } else {
        var e = easeInOut(t);
        this.yaw = this.anim.from.yaw + (this.anim.to.yaw - this.anim.from.yaw) * e;
        this.pitch = this.anim.from.pitch + (this.anim.to.pitch - this.anim.from.pitch) * e;
        this.dist = this.anim.from.dist + (this.anim.to.dist - this.anim.from.dist) * e;
      }
    } else {
      // 拖拽时只跟手，不叠加惯性；松手后才滑行
      if (!this.dragging && (Math.abs(this.vYaw) > 0.00005 || Math.abs(this.vPitch) > 0.00005)) {
        this.yaw += this.vYaw * f;
        this.pitch = clamp(this.pitch + this.vPitch * f, -1.45, 1.45);
        var damp = Math.pow(0.9, f);
        this.vYaw *= damp;
        this.vPitch *= damp;
      } else if (this.autoRotate && !this.activeId && now - this.lastInput > this.idleDelay) {
        this.yaw += dt * 0.00007; // 慢慢自转，约 90 秒一圈
      }
    }

    var ease = Math.min(1, f * 0.12);
    this.offsetX += (this.offsetXTarget - this.offsetX) * ease;
    this.offsetY += (this.offsetYTarget - this.offsetY) * ease;
    this._updateCenter();
  };

  /* ---------- 绘制 ---------- */

  StarSky.prototype._draw = function (now) {
    var ctx = this.ctx;
    var w = this.w;
    var h = this.h;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var cy = Math.cos(this.yaw);
    var sy = Math.sin(this.yaw);
    var cp = Math.cos(this.pitch);
    var sp = Math.sin(this.pitch);
    var D = this.dist;
    var F = this.focal;
    var cx = this.cx;
    var cyy = this.cy;
    var limb = F / Math.sqrt(D * D - 1);
    var self = this;

    // 相机在 (0,0,-D) 看向 +z；这里把世界坐标转到相机坐标
    function rotX(v) {
      return v[0] * cy + v[2] * sy;
    }
    function rotY(v) {
      return v[1] * cp - (-v[0] * sy + v[2] * cy) * sp;
    }
    function project(v) {
      var z2 = v[1] * sp + (-v[0] * sy + v[2] * cy) * cp;
      var depth = z2 + D;
      if (depth < 0.25) return null;
      var k = F / depth;
      return { x: cx + rotX(v) * k, y: cyy - rotY(v) * k, z: z2, k: k };
    }

    /* 1) 球体本身：一圈淡淡的大气辉光 + 球面底色 */
    var halo = ctx.createRadialGradient(cx, cyy, limb * 0.9, cx, cyy, limb * 1.32);
    halo.addColorStop(0, 'rgba(90,130,255,0.20)');
    halo.addColorStop(1, 'rgba(90,130,255,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cyy, limb * 1.32, 0, TAU);
    ctx.fill();

    var body = ctx.createRadialGradient(cx - limb * 0.35, cyy - limb * 0.4, limb * 0.05, cx, cyy, limb);
    body.addColorStop(0, 'rgba(40,62,150,0.24)');
    body.addColorStop(0.6, 'rgba(14,22,70,0.22)');
    body.addColorStop(1, 'rgba(6,10,34,0.10)');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(cx, cyy, limb, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,180,255,0.30)';
    ctx.lineWidth = 1;
    ctx.stroke();

    /* 2) 银河：真实轮廓的柔光点 */
    ctx.globalCompositeOperation = 'lighter';
    for (var m = 0; m < this.mw.length; m++) {
      var mp = this.mw[m];
      var v = mp.v;
      var x1 = v[0] * cy + v[2] * sy;
      var z1 = -v[0] * sy + v[2] * cy;
      var y2 = v[1] * cp - z1 * sp;
      var z2 = v[1] * sp + z1 * cp;
      var depth = z2 + D;
      if (depth < 0.25 || z2 < -0.25) continue;
      var k = F / depth;
      var sx = cx + x1 * k;
      var syy = cyy - y2 * k;
      if (sx < -90 || sx > w + 90 || syy < -90 || syy > h + 90) continue;
      var vis = z2 > 0 ? 0.45 + 0.55 * z2 : 0.12;
      var R = 0.115 * k;
      ctx.globalAlpha = 0.034 * mp.depth * vis;
      ctx.drawImage(this.softSprite, sx - R, syy - R, R * 2, R * 2);
    }
    ctx.globalAlpha = 1; // 复位，否则后面的连线和经纬网会跟着几乎透明

    /* 3) 深空天体 */
    for (var n = 0; n < this.nebulae.length; n++) {
      var nb = this.nebulae[n];
      var pnb = project(nb.v);
      if (!pnb || pnb.z < -0.15) continue;
      var na = nb.alpha * clamp((pnb.z + 0.15) / 0.7, 0, 1);
      var nr = nb.r * pnb.k;
      var ng = ctx.createRadialGradient(pnb.x, pnb.y, 0, pnb.x, pnb.y, nr);
      ng.addColorStop(0, 'rgba(' + nb.color.join(',') + ',' + na.toFixed(3) + ')');
      ng.addColorStop(1, 'rgba(' + nb.color.join(',') + ',0)');
      ctx.fillStyle = ng;
      ctx.beginPath();
      ctx.arc(pnb.x, pnb.y, nr, 0, TAU);
      ctx.fill();
    }

    /* 4) 赤经赤纬网 */
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'round';
    function drawPolyline(pts, stroke, width) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.beginPath();
      var open = false;
      for (var i = 0; i < pts.length; i++) {
        var p = project(pts[i]);
        if (p && p.z > -0.02) {
          if (open) ctx.lineTo(p.x, p.y);
          else ctx.moveTo(p.x, p.y);
          open = true;
        } else {
          open = false;
        }
      }
      ctx.stroke();
    }
    for (var g = 0; g < this.graticule.length; g++) {
      drawPolyline(this.graticule[g].pts, 'rgba(140,170,255,' + this.graticule[g].alpha + ')', 1);
    }

    /* 5) 真实星座连线：画得淡一些，别和前景的图标抢 */
    ctx.strokeStyle = 'rgba(130,178,255,0.24)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var L = 0; L < this.lines.length; L++) {
      var line = this.lines[L];
      var open2 = false;
      for (var li = 0; li < line.length; li++) {
        var lp = project(line[li]);
        if (lp && lp.z > 0.02) {
          if (open2) ctx.lineTo(lp.x, lp.y);
          else ctx.moveTo(lp.x, lp.y);
          open2 = true;
        } else {
          open2 = false;
        }
      }
    }
    ctx.stroke();

    /* 6) 真实恒星 */
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < this.stars.length; i++) {
      var s = this.stars[i];
      var sv = s.v;
      var sx1 = sv[0] * cy + sv[2] * sy;
      var sz1 = -sv[0] * sy + sv[2] * cy;
      var sy2 = sv[1] * cp - sz1 * sp;
      var sz2 = sv[1] * sp + sz1 * cp;
      var sdepth = sz2 + D;
      if (sdepth < 0.25) continue;
      var sk = F / sdepth;
      var px = cx + sx1 * sk;
      var py = cyy - sy2 * sk;
      if (px < -12 || px > w + 12 || py < -12 || py > h + 12) continue;

      var a = s.alpha * (sz2 > 0 ? 0.4 + 0.6 * sz2 : 0.1);
      a *= 0.86 + 0.14 * Math.sin(now * 0.001 * s.speed + s.phase);
      var size = s.size * (D / sdepth);

      ctx.globalAlpha = a;
      if (size < 1.5) {
        ctx.fillStyle = s.color;
        ctx.fillRect(px - size / 2, py - size / 2, size, size);
      } else {
        var R2 = size * 2.4;
        ctx.drawImage(self._makeSprite(s.color), px - R2, py - R2, R2 * 2, R2 * 2);
      }
    }
    ctx.globalAlpha = 1;

    /* 7) 图标：底色 → 连线 → 星点 */
    ctx.globalCompositeOperation = 'source-over';
    this.labelRects = [];
    var candidates = [];
    for (var c = 0; c < this.items.length; c++) {
      var con = this.items[c];
      var pc = project(con.center);
      con._facing = !!pc && pc.z > 0.06;
      con._proj = con.vecs.map(project);
      if (!con._facing) continue;

      var facing = clamp((pc.z - 0.06) / 0.35, 0, 1);
      var isActive = con.id === this.activeId;
      var isHover = con.id === this.hoverId;
      var strong = isActive || isHover;

      // 图标背后垫一块深色，避免和背景星空混在一起
      var half0 = (con.size || 0.19) * pc.k * 1.15;
      var plate = ctx.createRadialGradient(pc.x, pc.y, 0, pc.x, pc.y, half0);
      plate.addColorStop(0, 'rgba(6,10,32,' + (0.66 * facing).toFixed(3) + ')');
      plate.addColorStop(0.7, 'rgba(6,10,32,' + (0.4 * facing).toFixed(3) + ')');
      plate.addColorStop(1, 'rgba(6,10,32,0)');
      ctx.fillStyle = plate;
      ctx.beginPath();
      ctx.arc(pc.x, pc.y, half0, 0, TAU);
      ctx.fill();

      // 底色：让图案更好认
      if (con.fills.length) {
        ctx.fillStyle = isActive
          ? 'rgba(255,214,130,' + (0.24 * facing).toFixed(3) + ')'
          : isHover
          ? 'rgba(170,215,255,' + (0.22 * facing).toFixed(3) + ')'
          : 'rgba(120,170,255,' + (0.14 * facing).toFixed(3) + ')';
        for (var fi = 0; fi < con.fills.length; fi++) {
          var poly = con.fills[fi];
          var ok = true;
          ctx.beginPath();
          for (var pi = 0; pi < poly.length; pi++) {
            var pp = con._proj[poly[pi]];
            if (!pp) {
              ok = false;
              break;
            }
            if (pi === 0) ctx.moveTo(pp.x, pp.y);
            else ctx.lineTo(pp.x, pp.y);
          }
          if (ok) {
            ctx.closePath();
            ctx.fill();
          }
        }
      }

      // 连线
      ctx.lineWidth = strong ? 2.2 : 1.9;
      ctx.strokeStyle = isActive
        ? 'rgba(255,214,130,' + (0.95 * facing).toFixed(3) + ')'
        : isHover
        ? 'rgba(190,225,255,' + (0.95 * facing).toFixed(3) + ')'
        : 'rgba(178,212,255,' + (0.92 * facing).toFixed(3) + ')';
      ctx.beginPath();
      for (var li2 = 0; li2 < con.lineVecs.length; li2++) {
        var pa = con._proj[con.shape.lines[li2][0]];
        var pb = con._proj[con.shape.lines[li2][1]];
        if (!pa || !pb) continue;
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
      }
      ctx.stroke();

      // 图案上的星点
      for (var si = 0; si < con.mags.length; si++) {
        var ps = con._proj[si];
        if (!ps) continue;
        var mag = con.mags[si];
        var r = clamp((5.2 - mag) * 0.62, 1.1, 3.2) * (D / (ps.z + D)) * (strong ? 1.25 : 1);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = facing;
        var gr = r * (strong ? 4.2 : 3.2);
        ctx.drawImage(this._makeSprite(strong ? '#fff2cf' : '#dbe7ff'), ps.x - gr, ps.y - gr, gr * 2, gr * 2);
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ps.x, ps.y, r * 0.55, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 名称按钮先收集起来，等所有图标画完再统一排版
      if (pc.z > 0.2) {
        candidates.push({
          con: con,
          pc: pc,
          strong: strong,
          isActive: isActive,
          isHover: isHover,
          alpha: clamp((pc.z - 0.2) / 0.25, 0, 1)
        });
      }
    }

    /* 8) 名称按钮：越靠近正中的越优先，重叠的先让一让 */
    candidates.sort(function (a, b) {
      return b.isActive - a.isActive || b.strong - a.strong || b.pc.z - a.pc.z;
    });
    for (var q = 0; q < candidates.length; q++) {
      var cd = candidates[q];
      var con2 = cd.con;
      var strong2 = cd.strong;
      var title = con2.label;

      ctx.font = '600 13px "PingFang SC","Microsoft YaHei","Hiragino Sans GB",system-ui,sans-serif';
      var bw = ctx.measureText(title).width + 28;
      var bh = 30;

      // 依次尝试几个位置：图案下方居中 → 上方居中 → 下方左右错开 → 上方左右错开
      var half = (con2.size || 0.19) * cd.pc.k; // 图案在屏幕上的半高（像素）
      var below = half + 8;
      var above = -(half + 8 + bh);
      var anchors = [
        [0, below],
        [0, above],
        [-0.6, below],
        [0.6, below],
        [-0.6, above],
        [0.6, above]
      ];
      var bx = 0;
      var by = 0;
      var placed = false;
      for (var ai = 0; ai < anchors.length && !placed; ai++) {
        bx = cd.pc.x - bw / 2 + anchors[ai][0] * bw;
        by = cd.pc.y + anchors[ai][1];
        if (bx < 4 || bx + bw > w - 4 || by < 4 || by + bh > h - 132) continue;
        var clash = false;
        if (!strong2) {
          for (var r2 = 0; r2 < this.labelRects.length; r2++) {
            var o = this.labelRects[r2];
            if (bx < o.x + o.w + 6 && bx + bw + 6 > o.x && by < o.y + o.h + 4 && by + bh + 4 > o.y) {
              clash = true;
              break;
            }
          }
        }
        if (!clash) placed = true;
      }
      if (!placed) continue;

      ctx.globalAlpha = cd.alpha;
      roundRect(ctx, bx, by, bw, bh, 15);
      ctx.fillStyle = strong2 ? 'rgba(40,34,14,0.88)' : 'rgba(10,16,42,0.8)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = cd.isActive
        ? 'rgba(255,214,130,0.95)'
        : cd.isHover
        ? 'rgba(170,215,255,0.95)'
        : 'rgba(140,175,255,0.45)';
      ctx.stroke();

      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillStyle = cd.isActive ? '#ffe9b8' : '#e6ecff';
      ctx.fillText(title, bx + bw / 2, by + bh / 2 + 1);
      ctx.textAlign = 'left';
      ctx.globalAlpha = 1;

      this.labelRects.push({ id: con2.id, x: bx, y: by, w: bw, h: bh });
    }
  };

  global.StarSky = StarSky;
})(window);
