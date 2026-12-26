/*
 * app.js —— 把星图、底部按钮和简介窗口接到一起
 */
(function () {
  'use strict';

  var DATA = window.PROFILE_DATA;
  var list = DATA.nodes;
  var byId = {};
  list.forEach(function (c) {
    byId[c.id] = c;
  });

  var $ = function (id) {
    return document.getElementById(id);
  };

  var sky = new StarSky($('sky'), list);
  var dock = $('dock');
  var win = $('profile-window');
  var tooltip = $('tooltip');
  var currentId = null;

  /* ---------- 左上角个人信息 ---------- */
  $('avatar').textContent = DATA.profile.avatar;
  $('profile-name').textContent = DATA.profile.name;
  $('profile-title').textContent = DATA.profile.title;
  $('profile-tagline').textContent = DATA.profile.tagline;
  document.title = DATA.profile.name + ' · 个人主页';

  /* ---------- 把图标的坐标画成一小张 SVG（底部按钮和窗口标题用） ---------- */
  function shapeToSvg(shape) {
    var pts = shape.points;
    var out = '<svg viewBox="-1.3 -1.3 2.6 2.6" aria-hidden="true" focusable="false">';
    (shape.fills || []).forEach(function (poly) {
      out +=
        '<polygon class="f" points="' +
        poly
          .map(function (i) {
            return pts[i][0] + ',' + -pts[i][1];
          })
          .join(' ') +
        '"/>';
    });
    shape.lines.forEach(function (l) {
      out +=
        '<line class="l" x1="' + pts[l[0]][0] + '" y1="' + -pts[l[0]][1] +
        '" x2="' + pts[l[1]][0] + '" y2="' + -pts[l[1]][1] + '"/>';
    });
    pts.forEach(function (p) {
      var mag = p.length > 2 ? p[2] : 3;
      var r = Math.max(0.07, Math.min(0.2, (5.2 - mag) * 0.07));
      out += '<circle class="p" cx="' + p[0] + '" cy="' + -p[1] + '" r="' + r.toFixed(3) + '"/>';
    });
    return out + '</svg>';
  }

  /* ---------- 底部图标按钮 ---------- */
  list.forEach(function (c) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dock-btn';
    btn.dataset.id = c.id;
    btn.title = c.label + ' · ' + c.summary;
    btn.setAttribute('aria-label', c.label);
    btn.innerHTML = shapeToSvg(c.shape) + '<span class="name">' + c.label + '</span>';
    btn.addEventListener('click', function () {
      if (currentId === c.id) {
        sky.focusOn(c.id);
      } else {
        open(c.id, true);
      }
    });
    dock.appendChild(btn);
  });

  function setActiveButton(id) {
    Array.prototype.forEach.call(dock.children, function (b) {
      var on = b.dataset.id === id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-current', on ? 'true' : 'false');
      if (on) b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    });
  }

  /* ---------- 正文渲染 ---------- */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function renderBlock(b) {
    var items = b.items || [];
    switch (b.type) {
      case 'text':
        return '<p class="b-text">' + esc(b.text) + '</p>';

      case 'kv':
        return (
          '<dl class="b-kv">' +
          items
            .map(function (i) {
              return '<div><dt>' + esc(i.k) + '</dt><dd>' + esc(i.v) + '</dd></div>';
            })
            .join('') +
          '</dl>'
        );

      case 'bars':
        return (
          '<ul class="b-bars">' +
          items
            .map(function (i) {
              var lv = Math.max(0, Math.min(100, Number(i.level) || 0));
              return (
                '<li><span class="name">' + esc(i.name) + '</span>' +
                '<span class="num">' + lv + '</span>' +
                '<span class="bar"><i style="--lv:' + lv + '%"></i></span></li>'
              );
            })
            .join('') +
          '</ul>'
        );

      case 'tags':
        return (
          '<ul class="b-tags">' +
          items
            .map(function (t) {
              return '<li>' + esc(t) + '</li>';
            })
            .join('') +
          '</ul>'
        );

      case 'list':
        return (
          '<ul class="b-list">' +
          items
            .map(function (i) {
              return (
                '<li><h3>' + esc(i.title) + '</h3>' +
                (i.meta ? '<span class="meta">' + esc(i.meta) + '</span>' : '') +
                (i.desc ? '<p>' + esc(i.desc) + '</p>' : '') +
                (i.tags
                  ? '<div class="mini-tags">' +
                    i.tags
                      .map(function (t) {
                        return '<span>' + esc(t) + '</span>';
                      })
                      .join('') +
                    '</div>'
                  : '') +
                '</li>'
              );
            })
            .join('') +
          '</ul>'
        );

      case 'timeline':
        return (
          '<ol class="b-timeline">' +
          items
            .map(function (i) {
              return (
                '<li><span class="date">' + esc(i.date) + '</span>' +
                '<h3>' + esc(i.title) + '</h3>' +
                (i.desc ? '<p>' + esc(i.desc) + '</p>' : '') +
                '</li>'
              );
            })
            .join('') +
          '</ol>'
        );

      case 'cards':
        return (
          '<ul class="b-cards">' +
          items
            .map(function (i) {
              return (
                '<li><span class="badge">' + esc(i.badge) + '</span>' +
                '<h3>' + esc(i.title) + '</h3>' +
                '<p>' + esc(i.desc) + '</p></li>'
              );
            })
            .join('') +
          '</ul>'
        );

      default:
        return '';
    }
  }

  /* ---------- 打开 / 关闭窗口 ---------- */
  function isWide() {
    return window.innerWidth > 900;
  }

  // 窗口打开后，把星图挪到没被挡住的一侧
  function applyOffset() {
    if (!currentId) {
      sky.offsetXTarget = 0;
      sky.offsetYTarget = 0;
    } else if (isWide()) {
      sky.offsetXTarget = -(win.offsetWidth / 2 + 16);
      sky.offsetYTarget = 0;
    } else {
      sky.offsetXTarget = 0;
      sky.offsetYTarget = -window.innerHeight * 0.17;
    }
  }

  // 点开星座时拉到多近：宽屏拉近一点，小屏要退远一点才看得到整颗球
  function focusDist() {
    return isWide() ? Math.min(sky.dist, 2.4) : 3.3;
  }

  function open(id, fly) {
    var c = byId[id];
    if (!c) return;
    currentId = id;
    sky.activeId = id;

    $('win-glyph').innerHTML = shapeToSvg(c.shape);
    $('win-title').textContent = c.label;
    $('win-summary').textContent = c.summary;
    $('win-body').innerHTML = c.content.map(renderBlock).join('');
    $('win-body').scrollTop = 0;
    $('win-index').textContent = list.indexOf(c) + 1 + ' / ' + list.length;

    win.classList.add('is-open');
    win.setAttribute('aria-hidden', 'false');
    setActiveButton(id);
    applyOffset();

    if (fly) sky.focusOn(id, { dist: focusDist() });
    if (history.replaceState) history.replaceState(null, '', '#' + id);
  }

  function close() {
    if (!currentId) return;
    currentId = null;
    sky.activeId = null;
    win.classList.remove('is-open');
    win.setAttribute('aria-hidden', 'true');
    setActiveButton(null);
    applyOffset();
    if (!isWide()) sky.zoomTo(sky.defaults.dist);
    if (history.replaceState) history.replaceState(null, '', location.pathname + location.search);
  }

  function step(delta) {
    if (!currentId) return;
    var i = list.indexOf(byId[currentId]);
    var next = list[(i + delta + list.length) % list.length];
    open(next.id, true);
  }

  $('win-close').addEventListener('click', close);
  $('win-prev').addEventListener('click', function () {
    step(-1);
  });
  $('win-next').addEventListener('click', function () {
    step(1);
  });

  /* ---------- 星图回调 ---------- */
  sky.onPick = function (id) {
    if (id === currentId) {
      sky.focusOn(id);
    } else {
      open(id, true);
    }
  };

  sky.onHover = function (id, x, y) {
    if (!id) {
      tooltip.classList.remove('is-show');
      return;
    }
    var c = byId[id];
    tooltip.textContent = c.label + '（点击查看）';
    tooltip.style.transform = 'translate(' + (x + 16) + 'px,' + (y + 18) + 'px)';
    tooltip.classList.add('is-show');
  };

  /* ---------- 右上角控制 ---------- */
  $('btn-reset').addEventListener('click', function () {
    sky.resetView();
  });

  var rotateBtn = $('btn-rotate');
  rotateBtn.addEventListener('click', function () {
    sky.autoRotate = !sky.autoRotate;
    rotateBtn.setAttribute('aria-pressed', String(sky.autoRotate));
    rotateBtn.textContent = '自动旋转：' + (sky.autoRotate ? '开' : '关');
  });

  /* ---------- 键盘 ---------- */
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') close();
    else if (e.key === '[') step(-1);
    else if (e.key === ']') step(1);
  });

  window.addEventListener('resize', applyOffset);

  /* ---------- 启动 ---------- */
  sky.lookAtSky(84, -6); // 开场看向猎户座（"项目"的文件夹图标就在它旁边）
  sky.start();

  var hash = location.hash.replace('#', '');
  if (byId[hash]) open(hash, true);

  // 方便在控制台里调试
  window.sky = sky;
})();
