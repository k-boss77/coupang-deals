/* 오늘의 가전·생활 특가 — GitHub Pages 정적 웹앱
 * data/catalog.json 을 불러와 탭·검색·필터·정렬·상세 모달·가격 추이 그래프를 렌더링한다.
 */
(function(){
  'use strict';
  var GROUP = {
    gold:    {label:'골드박스',   order:0},
    watch:   {label:'워치리스트', order:1},
    digital: {label:'가전·디지털', order:2},
    living:  {label:'생활용품',   order:3}
  };
  var TABS = ['all','watch','gold','digital','living'];
  var SORTS = ['rec','asc','desc'];
  var KEY = 'coupangDeals.web.v1';
  var PRICE_NOTE = 'API 확인가 (쿠폰·카드할인 미포함)';

  var $ = function(s){ return document.querySelector(s); };
  var fmt = function(n){ return String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
  var esc = function(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    });
  };

  var state = {tab:'all', q:'', rocket:false, free:false, sort:'rec'};
  try {
    var saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (saved && typeof saved === 'object') {
      if (TABS.indexOf(saved.tab) >= 0) state.tab = saved.tab;
      if (typeof saved.q === 'string') state.q = saved.q;
      state.rocket = !!saved.rocket;
      state.free = !!saved.free;
      if (SORTS.indexOf(saved.sort) >= 0) state.sort = saved.sort;
    }
  } catch(e) {}
  function saveState(){ try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch(e) {} }

  function srcList(it){
    return (it.srcs && it.srcs.length) ? it.srcs : [it.g];
  }
  function groupLabel(it){
    return srcList(it).slice().sort(function(a, b){
      return (GROUP[a] ? GROUP[a].order : 9) - (GROUP[b] ? GROUP[b].order : 9);
    }).map(function(k){ return GROUP[k] ? GROUP[k].label : k; }).join(' + ');
  }
  function isMissing(it){ return it.status === '미노출' || it.price == null; }

  function boot(DEALS){
    if (!DEALS || !Array.isArray(DEALS.items)) return;
    var items = DEALS.items;
    var WATCH_KW = (DEALS.watchlist && DEALS.watchlist.keywords) || [];
    var TOTAL_DAYS = DEALS.totalDays || DEALS.day || 1;

    function kwIdx(it){
      if (!it.kws || !it.kws.length) return 99;
      var best = 99;
      for (var i = 0; i < it.kws.length; i++) { var j = WATCH_KW.indexOf(it.kws[i]); if (j >= 0 && j < best) best = j; }
      return best;
    }

    var counts = {all: 0, watch:0, gold:0, digital:0, living:0};
    var rockets = 0, frees = 0;
    items.forEach(function(it){
      if (!isMissing(it)) counts.all++;
      if (it.rocket) rockets++;
      if (it.free) frees++;
      srcList(it).forEach(function(k){ if (counts[k] != null) counts[k]++; });
    });

    /* 요약·탭 숫자 채우기 */
    $('#fetchedLabel').textContent = DEALS.fetchedLabel || '-';
    var footFetched = $('#footFetched'); if (footFetched) footFetched.textContent = DEALS.fetchedLabel || '-';
    $('#totalCount').textContent = fmt(counts.all);
    document.querySelectorAll('.js-count').forEach(function(el){
      var g = el.getAttribute('data-group');
      el.textContent = fmt(counts[g] || 0);
    });
    $('#allStatSub').textContent = '로켓 ' + fmt(rockets) + ' · 무료 ' + fmt(frees);
    document.querySelectorAll('.js-bar').forEach(function(el){
      var g = el.getAttribute('data-group');
      var pct = counts.all ? Math.max(3, Math.round((counts[g] || 0) / counts.all * 100)) : 0;
      el.style.width = pct + '%';
    });
    document.querySelectorAll('.cnt[data-count]').forEach(function(el){
      var k = el.getAttribute('data-count');
      el.textContent = fmt(counts[k] || 0);
    });
    var daysEl = $('#dayCount'); if (daysEl) daysEl.textContent = String(TOTAL_DAYS);
    var missN = items.filter(isMissing).length;
    var missEl = $('#missNote');
    if (missEl) {
      if (missN) { missEl.textContent = ' · 오늘 미노출 ' + missN + '개'; missEl.hidden = false; }
      else missEl.hidden = true;
    }

    var grid = $('#grid'), emptyBox = $('#empty'), resultEl = $('#result');
    var input = $('#q'), qclear = $('#qclear'), sortSel = $('#sort');
    var fRocket = $('#fRocket'), fFree = $('#fFree'), resetBtn = $('#reset');
    var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
    var stats = Array.prototype.slice.call(document.querySelectorAll('.stat'));

    function priceKey(it){ return isMissing(it) ? Infinity : it.price; }

    function getView(){
      var tokens = state.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
      var arr = items.filter(function(it){
        if (state.tab !== 'all' && srcList(it).indexOf(state.tab) < 0) return false;
        if (state.rocket && !it.rocket) return false;
        if (state.free && !it.free) return false;
        if (tokens.length) {
          var n = it.name.toLowerCase();
          for (var i = 0; i < tokens.length; i++) if (n.indexOf(tokens[i]) < 0) return false;
        }
        return true;
      });
      arr.sort(function(a, b){
        var ap = priceKey(a), bp = priceKey(b);
        if (state.sort === 'asc') return (ap - bp) || ((a.rank || 999) - (b.rank || 999)) || (a.id - b.id);
        if (state.sort === 'desc') return (bp - ap) || ((a.rank || 999) - (b.rank || 999)) || (a.id - b.id);
        if (state.tab === 'watch') return (kwIdx(a) - kwIdx(b)) || ((a.rank || 999) - (b.rank || 999)) || (ap - bp) || (a.id - b.id);
        return ((a.rank || 999) - (b.rank || 999)) || ((GROUP[a.g] ? GROUP[a.g].order : 9) - (GROUP[b.g] ? GROUP[b.g].order : 9)) || (ap - bp) || (a.id - b.id);
      });
      return arr;
    }

    function makeBadges(container, it){
      container.textContent = '';
      if (isMissing(it)) {
        var m = document.createElement('span');
        m.className = 'bdg miss';
        m.textContent = '오늘 미노출';
        container.appendChild(m);
      }
      if (it.rocket) {
        var r = document.createElement('span');
        r.className = 'bdg rocket';
        r.textContent = '🚀 로켓배송';
        container.appendChild(r);
      }
      if (it.free) {
        var f = document.createElement('span');
        f.className = 'bdg free';
        f.textContent = '🆓 무료배송';
        container.appendChild(f);
      }
      if (!container.childNodes.length) container.style.display = 'none';
      else container.style.display = '';
    }

    function attachImg(img, box, url, alt){
      if (!url) { box.classList.add('noimg'); return; }
      img.alt = alt || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', function(){
        box.classList.add('noimg');
        if (img.parentNode) img.parentNode.removeChild(img);
      });
      img.src = url;
    }

    function makeCard(it){
      var miss = isMissing(it);
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'card' + (miss ? ' is-missing' : '');
      card.setAttribute('data-id', String(it.id));
      card.setAttribute('aria-label', it.name + ', ' + (miss ? '오늘 미노출' : fmt(it.price) + '원') + '. 상세 보기');

      var thumb = document.createElement('div');
      thumb.className = 'thumb';
      var img = document.createElement('img');
      attachImg(img, thumb, it.image, '');
      thumb.appendChild(img);

      if (it.rank != null) {
        var rank = document.createElement('span');
        rank.className = 'rank' + (it.rank <= 3 ? ' top' : '');
        rank.textContent = it.rank + '위';
        thumb.appendChild(rank);
      }

      if (miss || it.rocket || it.free) {
        var badges = document.createElement('div');
        badges.className = 'tbadges';
        makeBadges(badges, it);
        thumb.appendChild(badges);
      }
      card.appendChild(thumb);

      var body = document.createElement('div');
      body.className = 'cbody';
      var cat = document.createElement('span');
      cat.className = 'ccat ' + it.g;
      cat.textContent = groupLabel(it);
      body.appendChild(cat);
      if (it.kws && it.kws.length) {
        var kwRow = document.createElement('div');
        kwRow.className = 'ckw';
        it.kws.forEach(function(k){
          var kb = document.createElement('span');
          kb.className = 'kwb';
          kb.textContent = '#' + k;
          kwRow.appendChild(kb);
        });
        body.appendChild(kwRow);
      }
      var nm = document.createElement('span');
      nm.className = 'cname';
      nm.textContent = it.name;
      body.appendChild(nm);

      var pr = document.createElement('span');
      pr.className = 'cprice' + (miss ? ' miss' : '');
      var b = document.createElement('b');
      var won = document.createElement('i');
      if (miss) {
        b.textContent = '미노출';
      } else {
        b.textContent = fmt(it.price);
        won.textContent = '원';
      }
      pr.appendChild(b);
      if (!miss) pr.appendChild(won);
      body.appendChild(pr);

      var priceNote = document.createElement('span');
      priceNote.className = 'cprice-note';
      if (miss) {
        var lp = it.history && it.history.lastPrice;
        priceNote.textContent = '오늘 검색 결과 없음' + (lp != null ? ' · 마지막 확인가 ' + fmt(lp) + '원' : '');
      } else {
        priceNote.textContent = PRICE_NOTE;
      }
      body.appendChild(priceNote);
      card.appendChild(body);

      card.addEventListener('click', function(){ openModal(it.id, card); });
      return card;
    }

    function syncControls(){
      input.value = state.q;
      qclear.hidden = !state.q;
      sortSel.value = state.sort;
      fRocket.setAttribute('aria-pressed', state.rocket ? 'true' : 'false');
      fFree.setAttribute('aria-pressed', state.free ? 'true' : 'false');
      tabs.forEach(function(t){
        t.setAttribute('aria-selected', t.getAttribute('data-tab') === state.tab ? 'true' : 'false');
        t.tabIndex = t.getAttribute('data-tab') === state.tab ? 0 : -1;
      });
      stats.forEach(function(s){
        s.setAttribute('aria-pressed', s.getAttribute('data-tab') === state.tab ? 'true' : 'false');
      });
      resetBtn.hidden = !(state.q || state.rocket || state.free);
    }

    function render(){
      var view = getView();
      var frag = document.createDocumentFragment();
      view.forEach(function(it){ frag.appendChild(makeCard(it)); });
      grid.textContent = '';
      grid.appendChild(frag);
      grid.hidden = view.length === 0;
      emptyBox.hidden = view.length !== 0;
      resultEl.innerHTML = '<b>' + fmt(view.length) + '</b>개';
      syncControls();
    }

    function setTab(tab){
      if (TABS.indexOf(tab) < 0) return;
      state.tab = tab; saveState(); render();
    }

    tabs.forEach(function(t){
      t.addEventListener('click', function(){ setTab(t.getAttribute('data-tab')); });
      t.addEventListener('keydown', function(e){
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        var i = tabs.indexOf(t);
        var next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        next.focus(); setTab(next.getAttribute('data-tab'));
      });
    });
    stats.forEach(function(s){
      s.addEventListener('click', function(){ setTab(s.getAttribute('data-tab')); });
    });
    input.addEventListener('input', function(){ state.q = input.value; saveState(); render(); });
    qclear.addEventListener('click', function(){ state.q = ''; saveState(); render(); input.focus(); });
    sortSel.addEventListener('change', function(){ state.sort = sortSel.value; saveState(); render(); });
    fRocket.addEventListener('click', function(){ state.rocket = !state.rocket; saveState(); render(); });
    fFree.addEventListener('click', function(){ state.free = !state.free; saveState(); render(); });
    resetBtn.addEventListener('click', function(){
      state.q = ''; state.rocket = false; state.free = false; saveState(); render();
    });
    $('#emptyReset').addEventListener('click', function(){
      state.tab = 'all'; state.q = ''; state.rocket = false; state.free = false; saveState(); render();
    });

    /* ===== 가격 추이 선 그래프 (실제 수집 이력만) ===== */
    function chartSvg(it){
      var series = (it.series || []).slice();
      var hist = it.history || {};
      var pts = [];
      series.forEach(function(s, i){
        if (s.price != null) pts.push({i: i, date: s.date, price: s.price});
      });
      if (!pts.length) {
        return '<p class="chart-empty">아직 기록된 가격이 없어요. 오늘 검색 결과에 없던 상품이라 다음 수집에서 다시 확인합니다.</p>';
      }
      var W = 360, H = 176, L = 50, R = 352, T = 26, B = 118;
      var n = series.length;
      var vals = pts.map(function(p){ return p.price; });
      var vmin = Math.min.apply(null, vals), vmax = Math.max.apply(null, vals);
      var pad = (vmax === vmin) ? Math.max(1, vmax * 0.02) : (vmax - vmin) * 0.16;
      var lo = vmin - pad, hi = vmax + pad;
      function xAt(i){ return n <= 1 ? (L + R) / 2 : L + (R - L) * (i / (n - 1)); }
      function yAt(v){ return B - (v - lo) / (hi - lo) * (B - T); }

      var grid = '';
      var gy = [T, (T + B) / 2, B];
      for (var g = 0; g < 3; g++) {
        var gv = g === 0 ? vmax : (g === 1 ? (vmin + vmax) / 2 : vmin);
        var showLabel = (vmax !== vmin) || g === 1;
        grid += '<line class="gline" x1="' + L + '" y1="' + gy[g].toFixed(1) + '" x2="' + R + '" y2="' + gy[g].toFixed(1) + '"></line>' +
                (showLabel ? '<text class="axl" x="' + (L - 6) + '" y="' + (gy[g] + 3).toFixed(1) + '" text-anchor="end">' + fmt(gv) + '</text>' : '');
      }

      // 실제 관측점 사이를 선으로 연결 (미노출 날짜는 끊어 표시)
      var path = '';
      var pen = false;
      for (var i = 0; i < n; i++) {
        var v = series[i].price;
        if (v == null) { pen = false; continue; }
        var cmd = pen ? 'L' : 'M';
        path += cmd + xAt(i).toFixed(1) + ' ' + yAt(v).toFixed(1) + ' ';
        pen = true;
      }

      // x축 날짜 라벨
      var step = n <= 7 ? 1 : Math.ceil(n / 6);
      var xlabels = '';
      for (var k = 0; k < n; k++) {
        if (n > 7 && k !== 0 && k !== n - 1 && (k % step !== 0)) continue;
        var lbl = series[k].date.slice(5).replace('-', '/');
        xlabels += '<text class="axis-t' + (k === n - 1 ? ' now' : '') + '" x="' + xAt(k).toFixed(1) + '" y="' + (B + 20) + '" text-anchor="middle">' + lbl + '</text>';
      }
      // 개별 점 + 마지막 관측점 가격 버블
      var dots = '';
      pts.forEach(function(p){
        var cx = xAt(p.i), cy = yAt(p.price);
        dots += '<circle class="pdot" cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + (p.i === pts[pts.length - 1].i ? 5 : 3.4) + '"></circle>';
      });
      var last = pts[pts.length - 1];
      var lx = xAt(last.i), ly = yAt(last.price);
      var label = fmt(last.price) + '원';
      var tw = 0;
      Array.from(label).forEach(function(ch){ tw += ch === '원' ? 10.5 : ch === ',' ? 3.2 : 6.6; });
      var bw = Math.ceil(tw) + 18;
      var bx = Math.max(4, Math.min(W - bw - 4, lx - bw / 2));
      var by = Math.max(2, ly - 34);
      var bubble = '<path class="bubble" d="M ' + (lx - 5).toFixed(1) + ' ' + (by + 22).toFixed(1) + ' L ' + lx.toFixed(1) + ' ' + (by + 28).toFixed(1) + ' L ' + (lx + 5).toFixed(1) + ' ' + (by + 22).toFixed(1) + ' Z"></path>' +
        '<rect class="bubble" x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw + '" height="22" rx="7"></rect>' +
        '<text class="bubble-t" x="' + (bx + bw / 2).toFixed(1) + '" y="' + (by + 15.5).toFixed(1) + '" text-anchor="middle">' + label + '</text>';

      var aria = '가격 추이 선 그래프. ' + pts.length + '회 관측. ' +
        pts.map(function(p){ return p.date.slice(5) + ' ' + fmt(p.price) + '원'; }).join(', ') + '.';
      return '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(aria) + '">' +
        grid +
        (path ? '<path class="pl" d="' + path.trim() + '"></path>' : '') +
        dots + bubble + xlabels +
        '</svg>';
    }

    /* ===== 상세 모달 ===== */
    var overlay = $('#overlay'), sheet = $('#sheet'), closeBtn = $('#mClose');
    var mImg = $('#mImg'), mMedia = $('#mMedia'), mRank = $('#mRank'), mBadges = $('#mBadges');
    var mCat = $('#mCat'), mName = $('#mName'), mPrice = $('#mPrice'), mWon = $('#mWon');
    var mLink = $('#mLink'), mChart = $('#mChart'), mNote = $('#mNote');
    var mDaypill = $('#mDaypill'), mTrendNote = $('#mTrendNote'), mTrendSub = $('#mTrendSub');
    var lastFocus = null;

    function openModal(id, opener){
      var it = items.filter(function(x){ return x.id === id; })[0];
      if (!it) return;
      lastFocus = opener || document.activeElement;
      var miss = isMissing(it);
      var hist = it.history || {};

      mMedia.classList.remove('noimg');
      mImg.style.display = '';
      mImg.onerror = function(){ mMedia.classList.add('noimg'); };
      attachImgModal(it);
      if (it.rank != null) {
        mRank.hidden = false;
        mRank.textContent = it.rank + '위';
        mRank.className = 'rank' + (it.rank <= 3 ? ' top' : '');
      } else {
        mRank.hidden = true;
      }
      makeBadges(mBadges, it);

      mCat.textContent = '';
      var grp = document.createElement('span');
      grp.className = 'm-grp ' + it.g;
      grp.textContent = groupLabel(it);
      mCat.appendChild(grp);
      (it.kws || []).forEach(function(k){
        var kb = document.createElement('span');
        kb.className = 'kwb';
        kb.textContent = '#' + k;
        mCat.appendChild(kb);
      });
      var metaTxt = (it.cat ? ' ' + it.cat + ' ·' : '') + (miss ? ' 오늘 워치리스트 검색 결과 없음' : (it.rank != null ? ' 순위 ' + it.rank + '위' : ''));
      mCat.appendChild(document.createTextNode(metaTxt));

      mName.textContent = it.name;
      if (miss) {
        mPrice.textContent = '미노출';
        mPrice.classList.add('is-text');
        if (mWon) mWon.hidden = true;
        mNote.textContent = '오늘 검색 결과에 없음' + (hist.lastPrice != null ? ' · 마지막 확인가 ' + fmt(hist.lastPrice) + '원' : '');
      } else {
        mPrice.textContent = fmt(it.price);
        mPrice.classList.remove('is-text');
        if (mWon) mWon.hidden = false;
        mNote.textContent = PRICE_NOTE;
      }
      mLink.href = it.url || '#';

      /* 이력 배지·문구: 관측 3회 미만은 살 때 지수 단정 금지 */
      var obs = hist.obs || 0;
      if (miss) {
        mDaypill.textContent = '오늘 미노출 · 관측 ' + obs + '회';
        mDaypill.className = 'daypill miss';
      } else if (obs >= 3) {
        if (hist.isLowest) {
          mDaypill.textContent = '최근 ' + obs + '일 관측 중 최저';
          mDaypill.className = 'daypill low';
        } else {
          mDaypill.textContent = '최근 ' + obs + '일 관측 최저 ' + fmt(hist.min) + '원';
          mDaypill.className = 'daypill';
        }
      } else {
        mDaypill.textContent = '이력 부족 (' + Math.max(obs, 1) + '일차)';
        mDaypill.className = 'daypill';
      }

      if (obs >= 3) {
        var diffTxt = '';
        if (!miss && hist.median != null) {
          var diff = it.price - hist.median;
          var pct = hist.median ? Math.round(diff / hist.median * 100) : 0;
          diffTxt = ' · 중앙값 대비 ' + (diff > 0 ? '+' : '') + pct + '%';
        }
        mTrendNote.innerHTML = '<b>최근 ' + obs + '일 관측</b> 최저 ' + fmt(hist.min) + '원 · 중앙값 ' + fmt(hist.median) +
          '원 · 최고 ' + fmt(hist.max) + '원' + esc(diffTxt) + '. 실제 수집된 API 확인가(쿠폰·카드할인 미포함) 기준입니다.';
      } else {
        mTrendNote.innerHTML = '<b>이력이 3회 미만(' + Math.max(obs, 1) + '일차)</b>이라 살 때 지수를 단정하지 않아요. ' +
          '지금까지 실제로 수집된 가격만 그래프에 그리며, 매일 자동 수집되면 가격 변동 선이 이어집니다.';
      }
      mTrendSub.textContent = '수집 기준 ' + (DEALS.fetchedLabel || '-') + ' (KST) · 전체 ' + TOTAL_DAYS + '일차 · 관측 ' + obs + '회';
      mChart.innerHTML = chartSvg(it);

      overlay.hidden = false;
      document.body.classList.add('modal-open');
      sheet.scrollTop = 0;
      setTimeout(function(){ closeBtn.focus(); }, 30);
    }

    function attachImgModal(it){
      mImg.onerror = function(){ mMedia.classList.add('noimg'); };
      if (!it.image) { mMedia.classList.add('noimg'); return; }
      mImg.alt = it.name;
      mImg.src = it.image;
    }

    function closeModal(){
      if (overlay.hidden) return;
      overlay.hidden = true;
      document.body.classList.remove('modal-open');
      if (lastFocus && document.contains(lastFocus)) { try { lastFocus.focus(); } catch(e) {} }
    }

    closeBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', function(e){ if (e.target === overlay) closeModal(); });
    document.addEventListener('keydown', function(e){
      if (overlay.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
      if (e.key === 'Tab') {
        var focusables = sheet.querySelectorAll('button, a[href]');
        if (!focusables.length) return;
        var first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    render();
    window.__DEALS_READY__ = true;
  }

  function showError(msg){
    var box = $('#empty');
    var grid = $('#grid');
    if (grid) grid.hidden = true;
    if (box) {
      box.hidden = false;
      var h = box.querySelector('h3'), p = box.querySelector('p');
      if (h) h.textContent = '데이터를 불러오지 못했어요';
      if (p) p.textContent = msg || '잠시 후 새로고침해 주세요.';
    }
  }

  fetch('data/catalog.json', {cache:'no-cache'})
    .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(boot)
    .catch(function(err){
      showError('catalog.json 을 읽지 못했습니다 (' + err.message + ')');
    });
})();
