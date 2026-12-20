/* 오늘의 가전·생활 특가 — GitHub Pages 정적 웹앱 (2026-12-17 디자인 개선본)
 * data/catalog.json 을 불러와 탭·검색·필터·정렬·상세 모달·가격 추이 그래프를 렌더링한다.
 * - 순위 배지는 출처(골드박스/워치리스트/가전·디지털/생활용품)를 함께 표기
 * - 가격 이력은 관측 3회 미만이면 "가격 이력 수집 중 · N회 관측", 3회 이상부터 최저 대비 변동률
 * - 가격대 필터·가격 하락순 정렬·맨위로·인기 키워드·모달 하단 고정 구매 버튼
 */
(function(){
  'use strict';
  /* 빌드 버전 — index.html 의 app.js?v= 쿼리, 자동 복구 스크립트의 V 와 같아야 한다 */
  var APP_VERSION = '20261220-1';
  window.__APP_V = APP_VERSION;
  var GROUP = {
    gold:    {label:'골드박스',   order:0},
    watch:   {label:'워치리스트', order:1},
    digital: {label:'가전·디지털', order:2},
    living:  {label:'생활용품',   order:3}
  };
  var TABS = ['all','watch','gold','digital','living'];
  var SORTS = ['rec','drop','asc','desc'];
  var BANDS = ['under10','10to30','30to100','over100'];
  var KEY = 'coupangDeals.web.v2';
  var PRICE_NOTE = '쿠폰·카드할인 전 확인가';
  /* 첫 화면에 바로 보이는 상위 카드는 eager + fetchpriority=high, 나머지는 lazy */
  var EAGER_CARDS = 12;
  var POP_CANDIDATES = ['청소기','가습기','에어프라이어','손난로','전기요','세제'];

  var $ = function(s){ return document.querySelector(s); };
  /* null 안전 헬퍼 — 이전 버전 HTML/app.js 가 캐시에 남아 요소가 없어도 크래시하지 않게 한다 */
  var setText = function(s, v){ var el = $(s); if (el) el.textContent = v; return el; };
  var on = function(el, ev, fn){ if (el && el.addEventListener) el.addEventListener(ev, fn); return el; };
  var fmt = function(n){ return String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
  var esc = function(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    });
  };
  /* GA4 이벤트 전송 — gtag.js 가 없거나 미로드면 조용히 건너뜁니다 */
  function track(name, params){
    try { if (typeof window.gtag === 'function') window.gtag('event', name, params || {}); } catch(e) {}
  }

  var state = {tab:'all', q:'', rocket:false, free:false, band:[], sort:'rec'};
  try {
    var saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (saved && typeof saved === 'object') {
      if (TABS.indexOf(saved.tab) >= 0) state.tab = saved.tab;
      if (typeof saved.q === 'string') state.q = saved.q;
      state.rocket = !!saved.rocket;
      state.free = !!saved.free;
      if (Array.isArray(saved.band)) state.band = saved.band.filter(function(b){ return BANDS.indexOf(b) >= 0; });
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
  function primaryGroup(it){
    return GROUP[it.g] ? it.g : (srcList(it)[0] || 'digital');
  }
  function rankLabel(it){
    if (it.rank == null) return '';
    var g = primaryGroup(it);
    /* 워치리스트는 키워드 검색 결과라 "N위"가 랭킹처럼 중복·혼동되므로 순위를 붙이지 않는다 */
    if (g === 'watch') return '';
    var lbl = GROUP[g] ? GROUP[g].label : '';
    return (lbl ? lbl + ' ' : '') + it.rank + '위';
  }
  function isMissing(it){ return it.status === '미노출' || it.price == null; }

  function seriesPrices(it){
    var out = [];
    (it.series || []).forEach(function(s){ if (s && s.price != null) out.push(s.price); });
    return out;
  }
  /* 전일(직전 관측) 대비 하락 */
  function dropInfo(it){
    var vals = seriesPrices(it);
    if (vals.length < 2) return null;
    var prev = vals[vals.length - 2], cur = vals[vals.length - 1];
    if (!(prev > cur)) return null;
    var amount = prev - cur;
    var pct = prev ? Math.round(amount / prev * 100) : 0;
    return {amount: amount, pct: pct, prev: prev, cur: cur};
  }
  function dropAmount(it){
    var d = dropInfo(it);
    return d ? d.amount : 0;
  }
  /* 가격 이력 정직 표기:
   * 관측 3회 미만 → "가격 이력 수집 중 · N회 관측"
   * 관측 3회 이상 → 직전까지 최저 대비 현재가 변동률 (더 낮으면 "최근 관측 최저 대비 -x%") */
  function histText(it){
    var h = it.history || {};
    var obs = h.obs || 0;
    if (isMissing(it)) {
      return {cls:'miss', text:'오늘 미노출'};
    }
    if (obs < 3) {
      return {cls:'collect', text:'가격 이력 수집 중 · ' + Math.max(obs, 1) + '회 관측'};
    }
    var vals = seriesPrices(it);
    var cur = it.price;
    var prior = vals.slice(0, -1);
    var ref = prior.length ? Math.min.apply(null, prior) : h.min;
    if (ref != null && cur < ref) {
      var down = Math.round((cur - ref) / ref * 100);
      if (down === 0) down = -1;
      return {cls:'low', text:'최근 관측 최저 대비 ' + down + '%'};
    }
    if (ref != null && cur === ref) {
      return {cls:'low', text:'최근 관측 최저'};
    }
    var up = ref ? Math.round((cur - ref) / ref * 100) : 0;
    return {cls:'up', text:'최근 관측 최저 대비 +' + up + '%'};
  }
  function inBand(price, band){
    if (price == null) return false;
    if (band === 'under10') return price <= 10000;
    if (band === '10to30') return price > 10000 && price <= 30000;
    if (band === '30to100') return price > 30000 && price <= 100000;
    if (band === 'over100') return price > 100000;
    return true;
  }

  function boot(DEALS){
    if (!DEALS || !Array.isArray(DEALS.items)) return;
    var items = DEALS.items;
    var TOTAL_DAYS = DEALS.totalDays || DEALS.day || 1;

    var counts = {all: 0, watch:0, gold:0, digital:0, living:0};
    items.forEach(function(it){
      if (!isMissing(it)) counts.all++;
      srcList(it).forEach(function(k){ if (counts[k] != null) counts[k]++; });
    });

    /* 머리말·탭 숫자 채우기 (요소가 없으면 조용히 건너뜀) */
    setText('#fetchedLabel', DEALS.fetchedLabel || '-');
    var footFetched = $('#footFetched'); if (footFetched) footFetched.textContent = DEALS.fetchedLabel || '-';
    setText('#totalCount', fmt(counts.all));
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
    var bandChips = Array.prototype.slice.call(document.querySelectorAll('.chip-price'));
    var popBox = $('#popKeywords');
    var toTop = $('#toTop');
    var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));

    /* 인기 키워드 (데이터에 실제로 있는 것만, 많은 순) */
    var POPULAR = POP_CANDIDATES.map(function(k){
      var n = items.filter(function(it){ return it.name && it.name.toLowerCase().indexOf(k.toLowerCase()) >= 0; }).length;
      return {k: k, n: n};
    }).filter(function(x){ return x.n > 0; }).sort(function(a, b){ return b.n - a.n; }).slice(0, 6).map(function(x){ return x.k; });
    if (popBox) {
      popBox.textContent = '';
      POPULAR.forEach(function(k){
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'popchip';
        b.textContent = '#' + k;
        b.addEventListener('click', function(){ usePopular(k); });
        popBox.appendChild(b);
      });
    }

    /* 워치리스트 수집 키워드 (모델명) — 카드에는 순위 대신 이 배지를 붙인다 */
    var WATCH_KW = (DEALS.watchlist && DEALS.watchlist.keywords) || [];
    function watchKeyword(it){
      var kws = it.kws || [];
      for (var i = 0; i < WATCH_KW.length; i++) if (kws.indexOf(WATCH_KW[i]) >= 0) return WATCH_KW[i];
      return kws[0] || '';
    }
    function priceKey(it){ return isMissing(it) ? Infinity : it.price; }

    function getView(){
      var tokens = state.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
      var arr = items.filter(function(it){
        if (state.tab !== 'all' && srcList(it).indexOf(state.tab) < 0) return false;
        if (state.rocket && !it.rocket) return false;
        if (state.free && !it.free) return false;
        if (state.band.length && !state.band.some(function(b){ return inBand(it.price, b); })) return false;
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
        if (state.sort === 'drop') {
          var ad = dropAmount(a), bd = dropAmount(b);
          if (bd !== ad) return bd - ad;
          return ((a.rank || 999) - (b.rank || 999)) || (ap - bp) || (a.id - b.id);
        }
        if (state.tab === 'watch') {
          function kwIdx(it){
            if (!it.kws || !it.kws.length) return 99;
            var WATCH_KW = (DEALS.watchlist && DEALS.watchlist.keywords) || [];
            var best = 99;
            for (var i = 0; i < it.kws.length; i++) { var j = WATCH_KW.indexOf(it.kws[i]); if (j >= 0 && j < best) best = j; }
            return best;
          }
          return (kwIdx(a) - kwIdx(b)) || ((a.rank || 999) - (b.rank || 999)) || (ap - bp) || (a.id - b.id);
        }
        return ((GROUP[a.g] ? GROUP[a.g].order : 9) - (GROUP[b.g] ? GROUP[b.g].order : 9)) || ((a.rank || 999) - (b.rank || 999)) || (ap - bp) || (a.id - b.id);
      });
      return arr;
    }

    /* 배지 최대 2개(배송: 로켓·무료) */
    function makeBadges(container, it){
      container.textContent = '';
      var list = [];
      if (isMissing(it)) list.push({cls:'bdg miss', text:'오늘 미노출'});
      if (it.rocket) list.push({cls:'bdg rocket', text:'🚀 로켓배송'});
      if (it.free) list.push({cls:'bdg free', text:'🆓 무료배송'});
      list.slice(0, 2).forEach(function(b){
        var el = document.createElement('span');
        el.className = b.cls;
        el.textContent = b.text;
        container.appendChild(el);
      });
      container.style.display = list.length ? '' : 'none';
    }

    /* 카드 이미지: 400px WebP 썸네일 우선 → 실패 시 원본 image 1회 fallback → 그래도 실패면 .noimg
     * 로드 완료 전까지 .thumb 스켈레톤이 보이고, load 되면 img.is-loaded 로 페이드인된다. */
    function attachImg(img, box, it, eager, alt){
      var thumb = (it && it.thumb) ? it.thumb : '';
      var orig = (it && it.image) ? it.image : '';
      var first = thumb || orig;
      box.classList.remove('loaded', 'noimg');
      img.classList.remove('is-loaded');
      if (!first) { box.classList.add('noimg'); return; }
      img.alt = alt || '';
      img.decoding = 'async';
      if (eager) {
        img.loading = 'eager';
        img.setAttribute('fetchpriority', 'high');
      } else {
        img.loading = 'lazy';
        img.removeAttribute('fetchpriority');
      }
      var showingThumb = !!thumb;
      function onLoad(){
        if (!img.naturalWidth) { onError(); return; }
        img.classList.add('is-loaded');
        box.classList.add('loaded');
      }
      function onError(){
        if (showingThumb && orig) {
          showingThumb = false;
          img.src = orig;
          if (img.complete && img.naturalWidth > 0) onLoad();
          return;
        }
        box.classList.add('noimg');
        box.classList.remove('loaded');
        if (img.parentNode) img.parentNode.removeChild(img);
      }
      img.addEventListener('load', onLoad);
      img.addEventListener('error', onError);
      img.src = first;
      if (img.complete && img.naturalWidth > 0) onLoad();
    }

    function makeCard(it, eager){
      var miss = isMissing(it);
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'card' + (miss ? ' is-missing' : '');
      card.setAttribute('data-id', String(it.id));
      card.setAttribute('aria-label', it.name + ', ' + (miss ? '오늘 미노출' : fmt(it.price) + '원') + (rankLabel(it) ? ', ' + rankLabel(it) : '') + '. 상세 보기');

      var thumb = document.createElement('div');
      thumb.className = 'thumb';
      var img = document.createElement('img');
      attachImg(img, thumb, it, eager, '');
      thumb.appendChild(img);

      var rl = rankLabel(it);
      if (rl) {
        var rank = document.createElement('span');
        rank.className = 'rank' + (it.rank <= 3 ? ' top' : '');
        rank.textContent = rl;
        thumb.appendChild(rank);
      }
      var drop = dropInfo(it);
      if (drop) {
        var db = document.createElement('span');
        db.className = 'dropb';
        db.textContent = drop.pct >= 1 ? '▼ ' + drop.pct + '%' : '▼ ' + fmt(drop.amount) + '원';
        db.title = '직전 관측가 ' + fmt(drop.prev) + '원 → 오늘 ' + fmt(drop.cur) + '원';
        thumb.appendChild(db);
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
      var g = primaryGroup(it);
      var tagRow = document.createElement('div');
      tagRow.className = 'ctags';
      var cat = document.createElement('span');
      cat.className = 'ccat ' + g;
      cat.textContent = groupLabel(it);
      tagRow.appendChild(cat);
      /* 워치리스트는 순위 대신 수집 키워드(모델명) 배지 — 같은 상품이 전체 탭과 중복으로 보이지 않게 한다 */
      if (g === 'watch') {
        var wk = watchKeyword(it);
        if (wk) {
          var kbc = document.createElement('span');
          kbc.className = 'kwb';
          kbc.textContent = '#' + wk;
          kbc.title = '워치리스트 수집 키워드';
          tagRow.appendChild(kbc);
        }
      }
      body.appendChild(tagRow);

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

      var meta = document.createElement('span');
      meta.className = 'cmeta';
      var h = histText(it);
      var hc = document.createElement('span');
      hc.className = 'hchip ' + h.cls;
      hc.textContent = h.text;
      meta.appendChild(hc);
      body.appendChild(meta);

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
      if (input) input.value = state.q;
      if (qclear) qclear.hidden = !state.q;
      if (sortSel) sortSel.value = state.sort;
      if (fRocket) fRocket.setAttribute('aria-pressed', state.rocket ? 'true' : 'false');
      if (fFree) fFree.setAttribute('aria-pressed', state.free ? 'true' : 'false');
      bandChips.forEach(function(c){
        c.setAttribute('aria-pressed', state.band.indexOf(c.getAttribute('data-band')) >= 0 ? 'true' : 'false');
      });
      tabs.forEach(function(t){
        t.setAttribute('aria-selected', t.getAttribute('data-tab') === state.tab ? 'true' : 'false');
        t.tabIndex = t.getAttribute('data-tab') === state.tab ? 0 : -1;
      });
      if (resetBtn) resetBtn.hidden = !(state.q || state.rocket || state.free || state.band.length || state.sort !== 'rec');
    }

    function render(){
      if (!grid || !emptyBox || !resultEl) { window.__DEALS_DOM_MISMATCH__ = true; return; }
      var view = getView();
      var frag = document.createDocumentFragment();
      view.forEach(function(it, i){ frag.appendChild(makeCard(it, i < EAGER_CARDS)); });
      grid.textContent = '';
      grid.appendChild(frag);
      grid.hidden = view.length === 0;
      emptyBox.hidden = view.length !== 0;
      resultEl.innerHTML = '<b>' + fmt(view.length) + '</b>개';
      syncControls();
      updateToTop();
    }

    function setTab(tab){
      if (TABS.indexOf(tab) < 0) return;
      state.tab = tab; saveState(); render();
    }

    function usePopular(k){
      state.tab = 'all'; state.q = k; state.rocket = false; state.free = false; state.band = []; state.sort = 'rec';
      saveState(); render();
      window.scrollTo({top: 0, behavior: 'smooth'});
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
    on(input, 'input', function(){ state.q = input.value; saveState(); render(); });
    on(qclear, 'click', function(){ state.q = ''; saveState(); render(); if (input) input.focus(); });
    on(sortSel, 'change', function(){ state.sort = sortSel.value; saveState(); render(); });
    on(fRocket, 'click', function(){ state.rocket = !state.rocket; saveState(); render(); });
    on(fFree, 'click', function(){ state.free = !state.free; saveState(); render(); });
    bandChips.forEach(function(c){
      c.addEventListener('click', function(){
        var b = c.getAttribute('data-band');
        var i = state.band.indexOf(b);
        if (i >= 0) state.band.splice(i, 1); else state.band.push(b);
        saveState(); render();
      });
    });
    on(resetBtn, 'click', function(){
      state.q = ''; state.rocket = false; state.free = false; state.band = []; state.sort = 'rec';
      saveState(); render();
    });
    on($('#emptyReset'), 'click', function(){
      state.tab = 'all'; state.q = ''; state.rocket = false; state.free = false; state.band = []; state.sort = 'rec';
      saveState(); render();
    });

    /* 맨 위로 버튼 */
    function updateToTop(){
      if (!toTop) return;
      toTop.classList.toggle('show', window.scrollY > 420);
    }
    window.addEventListener('scroll', updateToTop, {passive: true});
    if (toTop) toTop.addEventListener('click', function(){
      window.scrollTo({top: 0, behavior: 'smooth'});
      try { input.blur(); } catch(e) {}
    });

    /* ===== 가격 추이 선 그래프 (실제 수집 이력만) ===== */
    function chartSvg(it){
      var series = (it.series || []).slice();
      var pts = [];
      series.forEach(function(s, i){
        if (s.price != null) pts.push({i: i, date: s.date, price: s.price});
      });
      if (!pts.length) {
        return '<p class="chart-empty">아직 기록된 가격이 없어요. 오늘 검색 결과에 없던 상품이라 다음 수집에서 다시 확인합니다.</p>';
      }
      var W = 360, H = 150, L = 50, R = 352, T = 22, B = 100;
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

      var path = '';
      var pen = false;
      for (var i = 0; i < n; i++) {
        var v = series[i].price;
        if (v == null) { pen = false; continue; }
        var cmd = pen ? 'L' : 'M';
        path += cmd + xAt(i).toFixed(1) + ' ' + yAt(v).toFixed(1) + ' ';
        pen = true;
      }

      var step = n <= 7 ? 1 : Math.ceil(n / 6);
      var xlabels = '';
      for (var k = 0; k < n; k++) {
        if (n > 7 && k !== 0 && k !== n - 1 && (k % step !== 0)) continue;
        var lbl = series[k].date.slice(5).replace('-', '/');
        xlabels += '<text class="axis-t' + (k === n - 1 ? ' now' : '') + '" x="' + xAt(k).toFixed(1) + '" y="' + (B + 20) + '" text-anchor="middle">' + lbl + '</text>';
      }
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
      var by = Math.max(2, ly - 32);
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
    var mTrend = $('#mTrend'), mChartToggle = $('#mChartToggle');
    var modalOk = !!(overlay && sheet && closeBtn && mName && mPrice && mLink && mChart && mTrend && mChartToggle);
    var lastFocus = null, curItem = null, chartExpanded = false;

    function applyChart(){
      if (!curItem || !modalOk) return;
      var obs = (curItem.history && curItem.history.obs) || 0;
      var enough = obs >= 3;
      mTrend.classList.toggle('compact', !enough);
      if (enough) {
        mChart.hidden = false;
        mChart.innerHTML = chartSvg(curItem);
        mChartToggle.hidden = true;
        mChartToggle.setAttribute('aria-expanded', 'true');
      } else if (chartExpanded) {
        mChart.hidden = false;
        mChart.innerHTML = chartSvg(curItem);
        mChartToggle.hidden = false;
        mChartToggle.textContent = '가격 그래프 접기';
        mChartToggle.setAttribute('aria-expanded', 'true');
      } else {
        mChart.hidden = true;
        mChart.innerHTML = '';
        mChartToggle.hidden = false;
        mChartToggle.textContent = '가격 그래프 펼쳐보기';
        mChartToggle.setAttribute('aria-expanded', 'false');
      }
    }
    mChartToggle.addEventListener('click', function(){
      chartExpanded = !chartExpanded;
      applyChart();
    });

    function openModal(id, opener){
      if (!modalOk) { window.__DEALS_DOM_MISMATCH__ = true; return; }
      var it = items.filter(function(x){ return x.id === id; })[0];
      if (!it) return;
      lastFocus = opener || document.activeElement;
      curItem = it;
      chartExpanded = false;
      var miss = isMissing(it);
      var hist = it.history || {};
      var obs = hist.obs || 0;

      mMedia.classList.remove('noimg');
      mImg.style.display = '';
      attachImgModal(it);
      var rlm = rankLabel(it);
      if (rlm) {
        mRank.hidden = false;
        mRank.textContent = rlm;
        mRank.className = 'rank' + (it.rank <= 3 ? ' top' : '');
      } else {
        mRank.hidden = true;
      }
      makeBadges(mBadges, it);

      mCat.textContent = '';
      var g = primaryGroup(it);
      var grp = document.createElement('span');
      grp.className = 'm-grp ' + g;
      grp.textContent = groupLabel(it);
      mCat.appendChild(grp);
      (it.kws || []).forEach(function(k){
        var kb = document.createElement('span');
        kb.className = 'kwb';
        kb.textContent = '#' + k;
        mCat.appendChild(kb);
      });
      var metaTxt = (it.cat ? ' ' + it.cat : '') + (miss ? ' · 오늘 검색 결과 없음' : (rlm ? ' · ' + rlm : ''));
      mCat.appendChild(document.createTextNode(metaTxt));

      mName.textContent = it.name;
      if (miss) {
        mPrice.textContent = '미노출';
        mPrice.classList.add('is-text');
        if (mWon) mWon.hidden = true;
        mNote.textContent = '오늘 검색 결과 없음' + (hist.lastPrice != null ? ' · 마지막 확인가 ' + fmt(hist.lastPrice) + '원' : '');
      } else {
        mPrice.textContent = fmt(it.price);
        mPrice.classList.remove('is-text');
        if (mWon) mWon.hidden = false;
        mNote.textContent = PRICE_NOTE;
      }
      mLink.href = it.url || '#';

      /* 이력 배지·문구: 관측 3회 미만은 살 때 지수 단정 금지 */
      if (miss) {
        mDaypill.textContent = '오늘 미노출 · 관측 ' + obs + '회';
        mDaypill.className = 'daypill miss';
      } else if (obs >= 3) {
        if (hist.isLowest) {
          mDaypill.textContent = '최근 ' + obs + '회 관측 중 최저';
          mDaypill.className = 'daypill low';
        } else {
          mDaypill.textContent = '관측 ' + obs + '회 · 최저 ' + fmt(hist.min) + '원';
          mDaypill.className = 'daypill';
        }
      } else {
        mDaypill.textContent = '가격 이력 수집 중 · ' + Math.max(obs, 1) + '회 관측';
        mDaypill.className = 'daypill';
      }

      if (obs >= 3) {
        var diffTxt = '';
        if (!miss && hist.median != null) {
          var diff = it.price - hist.median;
          var pct = hist.median ? Math.round(diff / hist.median * 100) : 0;
          diffTxt = ' · 중앙값 대비 ' + (diff > 0 ? '+' : '') + pct + '%';
        }
        mTrendNote.innerHTML = '<b>최근 ' + obs + '회 관측</b> 최저 ' + fmt(hist.min) + '원 · 중앙값 ' + fmt(hist.median) +
          '원 · 최고 ' + fmt(hist.max) + '원' + esc(diffTxt) + '. 실제 수집된 가격(쿠폰·카드할인 전) 기준입니다.';
      } else {
        mTrendNote.innerHTML = '<b>관측 ' + Math.max(obs, 1) + '회 · 이력 3회 미만</b>이라 가격 흐름을 단정하지 않아요. 매일 자동 수집되면 가격 변동이 이어집니다.';
      }
      mTrendSub.textContent = '수집 기준 ' + (DEALS.fetchedLabel || '-') + ' (KST) · 전체 ' + TOTAL_DAYS + '일차 · 관측 ' + obs + '회';
      applyChart();

      overlay.hidden = false;
      document.body.classList.add('modal-open');
      sheet.scrollTop = 0;
      setTimeout(function(){ closeBtn.focus(); }, 30);
    }

    function attachImgModal(it){
      /* 상세 모달은 고화질 원본 image 사용, 실패 시에만 썸네일로 fallback */
      mImg.onerror = function(){
        if (it.thumb && mImg.getAttribute('data-fallback') !== '1') {
          mImg.setAttribute('data-fallback', '1');
          mImg.src = it.thumb;
          return;
        }
        mMedia.classList.add('noimg');
      };
      mImg.removeAttribute('data-fallback');
      if (!it.image && !it.thumb) { mMedia.classList.add('noimg'); return; }
      mImg.alt = it.name;
      mImg.src = it.image || it.thumb;
    }

    function closeModal(){
      if (!overlay || overlay.hidden) return;
      overlay.hidden = true;
      document.body.classList.remove('modal-open');
      if (lastFocus && document.contains(lastFocus)) { try { lastFocus.focus(); } catch(e) {} }
    }

    on(closeBtn, 'click', closeModal);
    /* 쿠팡 파트너스 아웃바운드 클릭 → GA4 (상품명·분류·가격·링크) */
    on(mLink, 'click', function(){
      if (!curItem) return;
      track('outbound_coupang_click', {
        item_name: curItem.name || '',
        item_category: groupLabel(curItem),
        item_price: curItem.price == null ? 0 : curItem.price,
        link_url: curItem.url || '',
        item_id: curItem.pid || ''
      });
    });
    on(overlay, 'click', function(e){ if (e.target === overlay) closeModal(); });
    document.addEventListener('keydown', function(e){
      if (!overlay || overlay.hidden) return;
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
    window.__DEALS_ERROR__ = msg || 'error';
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
