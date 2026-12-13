/* ============================================================================
   だんどりシリーズ / ナイトだんどり 売上
   sales.js
   置き場所： サイトのルート（sales.html と同じ階層）

   集計はすべてデータベース側（008_sales.sql）で行います。
   この画面は数字を受け取って並べるだけです。
   ============================================================================ */

(function () {
  "use strict";

  var CFG = window.DANDORI_CONFIG || {};
  var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
  var S = { me: null, stores: [], store: null, daily: [], from: null, to: null };

  var $ = function (id) { return document.getElementById(id); };
  var yen = function (n) { return "¥" + (n || 0).toLocaleString("ja-JP"); };
  var man = function (n) {
    if (!n) return "0";
    return n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + "万" : String(n);
  };
  function ymd(d) { var t = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return t.toISOString().slice(0, 10); }  // その土地の日付（UTC にずれない）
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function toast(msg, kind) {
    var el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = msg;
    $("toast").appendChild(el);
    setTimeout(function () { el.remove(); }, kind === "err" ? 6000 : 3000);
  }
  function fail(e) {
    var m = (e && (e.message || e.details)) || String(e);
    toast(m.replace(/^.*?:\s*/, ""), "err");
    console.error(e);
  }
  var WD = ["日", "月", "火", "水", "木", "金", "土"];
  function mdw(iso) {
    var d = new Date(iso + "T00:00:00");
    return (d.getMonth() + 1) + "/" + d.getDate() + "（" + WD[d.getDay()] + "）";
  }

  /* ------------------------------------------------------------ ログイン */

  $("loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    $("loginBtn").disabled = true;
    sb.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value })
      .then(function (r) {
        $("loginBtn").disabled = false;
        if (r.error) { fail(r.error); return; }
        boot();
      });
  });
  $("logoutBtn").addEventListener("click", function () {
    sb.auth.signOut().then(function () { location.reload(); });
  });

  function showLogin() {
    $("login").classList.remove("hidden");
    $("app").classList.add("hidden");
  }

  function boot() {
    sb.auth.getSession().then(function (r) {
      var _u = (r && r.data && r.data.session) ? r.data.session.user : null;
      if (!_u) { showLogin(); return; }
      return sb.from("staff").select("*").eq("auth_user_id", _u.id).maybeSingle()
        .then(function (q) {
          if (q.error) { fail(q.error); return; }
          if (!q.data) { toast("このアカウントにスタッフ登録がありません。", "err"); return; }
          S.me = q.data;
          $("meName").textContent = S.me.name;
          $("login").classList.add("hidden");
          $("app").classList.remove("hidden");
          if (window.DANDORI_UI) window.DANDORI_UI.theme((CFG.theme || "dark")); else document.body.className = "theme-" + (CFG.theme || "dark");
          return loadStores();
        });
    }).catch(fail);
  }

  /*  お店のえらびかた
      ・その業種のお店だけを出します（store.industry を見ています）
      ・えらんだお店は、業種ごとに覚えます。
        更新しても、ページを移っても、入れかわりません。 */
  var MISEKEY = "dandori-store-" + (CFG.industry || "x");

  function loadStores() {
    return sb.rpc("store_list", { p_kind: CFG.industry || null })
      .then(function (q) {
        if (q.error || !q.data || !q.data.length) return storesFromTable();
        return putStores(q.data);
      })
      .catch(storesFromTable);
  }

  /*  store_list（022_mise.sql）がまだ入っていないときの、ひかえの道です */
  function storesFromTable() {
    return sb.from("store").select("*").eq("is_active", true).order("name")
      .then(function (q) {
        if (q.error) { fail(q.error); return; }
        var all = q.data || [];
        var mine = all.filter(function (s) { return s.industry === CFG.industry; });
        return putStores(mine.length ? mine : all);
      });
  }

  function putStores(rows) {
    S.stores = rows || [];
    if (!S.stores.length) { toast("店舗が登録されていません。", "err"); return; }
    $("storeSel").innerHTML = S.stores.map(function (s) {
      return '<option value="' + s.id + '">' + esc(s.name) + "</option>";
    }).join("");
    var keep = null;
    try { keep = localStorage.getItem(MISEKEY); } catch (e) {}
    var hit = S.stores.filter(function (s) { return s.id === keep; })[0];
    selectStore(hit ? hit.id : S.stores[0].id);
  }
  $("storeSel").addEventListener("change", function () { selectStore(this.value); });

  function selectStore(id) {
    S.store = S.stores.filter(function (s) { return s.id === id; })[0];
    $("storeSel").value = id;
    try { localStorage.setItem(MISEKEY, id); } catch (e) {}
    if (S.store.ui_theme) { if (window.DANDORI_UI) window.DANDORI_UI.theme(S.store.ui_theme); else document.body.className = "theme-" + S.store.ui_theme; }
    loadToday();
    /*  ほかの画面から「sales.html#day=2026-12-11」で来たら、その日の詳細を開く */
    var hd = /day=(\d{4}-\d{2}-\d{2})/.exec(location.hash || "");
    if (hd) {
      var hday = new Date(hd[1] + "T00:00:00");
      var hf = new Date(hday.getFullYear(), hday.getMonth(), 1), ht = new Date(hday.getFullYear(), hday.getMonth() + 1, 0);
      $("rFrom").value = ymd(hf); $("rTo").value = ymd(ht);
      load(ymd(hf), ymd(ht));
      dayDetail(hd[1]);
      try { history.replaceState(null, "", location.pathname); } catch (e) {}
      return;
    }
    setRange("month");
  }

  /* -------------------------------------------------------------- 今日 */

  function loadToday() {
    sb.rpc("night_sales_today", { p_store: S.store.id }).then(function (q) {
      if (q.error) { fail(q.error); return; }
      var t = (q.data && q.data[0]) || {};
      $("todayDate").textContent = t.business_date ? mdw(t.business_date) + " 営業ぶん" : "";

      var tiles = [
        { lb: "売上（締め済み）", v: yen(t.closed_sales), sub: t.closed_visits + "組　" + t.closed_guests + "名",
          lead: true },
        { lb: "開いている卓", v: t.open_visits ? yen(t.open_estimate) : "—",
          sub: t.open_visits ? t.open_visits + "組が進行中" : "なし" },
        { lb: "今夜の見込み", v: yen(t.total_estimate), sub: "締め済み＋進行中" },
        { lb: "客単価", v: yen(t.per_guest), sub: "締め済みぶん" },
        { lb: "現金", v: yen(t.cash), sub: "" },
        { lb: "カード", v: yen(t.card), sub: "" },
        { lb: "売掛", v: yen(t.credit), sub: t.credit ? "回収待ち" : "" }
      ];
      $("todayTiles").innerHTML = tiles.map(function (x) {
        return '<div class="tile' + (x.lead ? " lead" : "") + '">' +
          '<div class="lb">' + x.lb + "</div><div class='v'>" + x.v + "</div>" +
          (x.sub ? '<div class="sub">' + x.sub + "</div>" : "") + "</div>";
      }).join("");
    });
  }

  /* -------------------------------------------------------------- 期間 */

  Array.prototype.forEach.call(document.querySelectorAll("button[data-range]"), function (b) {
    b.addEventListener("click", function () { setRange(b.dataset.range); });
  });
  $("rGo").addEventListener("click", function () {
    if (!$("rFrom").value || !$("rTo").value) { toast("期間を選んでください", "err"); return; }
    load($("rFrom").value, $("rTo").value);
  });

  function setRange(kind) {
    var t = new Date(), f, to = t;
    if (kind === "month") {
      f = new Date(t.getFullYear(), t.getMonth(), 1);
    } else if (kind === "lastmonth") {
      f = new Date(t.getFullYear(), t.getMonth() - 1, 1);
      to = new Date(t.getFullYear(), t.getMonth(), 0);
    } else {
      f = new Date(t); f.setDate(f.getDate() - (Number(kind) - 1));
    }
    $("rFrom").value = ymd(f);
    $("rTo").value = ymd(to);
    load(ymd(f), ymd(to));
  }

  function load(from, to) {
    S.from = from; S.to = to;
    Promise.all([
      sb.rpc("night_sales_daily", { p_store: S.store.id, p_from: from, p_to: to }),
      sb.rpc("night_sales_category", { p_store: S.store.id, p_from: from, p_to: to }),
      sb.rpc("night_sales_cast", { p_store: S.store.id, p_from: from, p_to: to }),
      sb.rpc("night_sales_customer", { p_store: S.store.id, p_from: from, p_to: to, p_limit: 10 })
    ]).then(function (r) {
      if (r[0].error) { fail(r[0].error); return; }
      S.daily = r[0].data || [];
      renderRangeTiles();
      drawDaily();
      drawBars("catBars", (r[1].data || []).map(function (x) {
        return { name: x.label, value: x.amount, note: x.qty + "点　" + x.share + "%", act: "cat:" + x.category };
      }));
      drawBars("castBars", (r[2].data || []).map(function (x) {
        return { name: x.cast_name, value: x.sales,
                 note: "指名" + x.nominations + "　出勤" + x.work_days + "日", act: "cast:" + x.cast_id };
      }));
      renderCustomers(r[3].data || []);
      renderDailyTable();
    });
  }

  function sum(k) { return S.daily.reduce(function (a, x) { return a + (x[k] || 0); }, 0); }

  function renderRangeTiles() {
    var days = S.daily.filter(function (d) { return d.visits > 0; }).length;
    var sales = sum("sales"), guests = sum("guests"), visits = sum("visits");
    var best = S.daily.slice().sort(function (a, b) { return b.sales - a.sales; })[0];

    $("rangeTiles").innerHTML = [
      { lb: "売上合計", v: yen(sales), sub: days + "営業日", lead: true },
      { lb: "1日あたり", v: yen(days ? Math.round(sales / days) : 0), sub: "営業した日の平均" },
      { lb: "組数", v: visits.toLocaleString("ja-JP") + " 組", sub: guests + "名" },
      { lb: "客単価", v: yen(guests ? Math.round(sales / guests) : 0), sub: "" },
      { lb: "現金 / カード / 売掛", v: yen(sum("cash")),
        sub: "カード " + yen(sum("card")) + "　売掛 " + yen(sum("credit")) },
      { lb: "いちばん売れた日", v: best && best.sales ? yen(best.sales) : "—",
        sub: best && best.sales ? mdw(best.business_date) : "" }
    ].map(function (x) {
      return '<div class="tile' + (x.lead ? " lead" : "") + '">' +
        '<div class="lb">' + x.lb + "</div><div class='v'>" + x.v + "</div>" +
        (x.sub ? '<div class="sub">' + x.sub + "</div>" : "") + "</div>";
    }).join("");
  }

  /* -------------------------------------------------------------- 日別グラフ */

  function drawDaily() {
    var box = $("dailyChart");
    var data = S.daily;
    if (!data.length) { box.innerHTML = '<div class="empty">この期間に売上がありません。</div>'; return; }

    var W = 900, H = 240, padL = 52, padR = 12, padT = 14, padB = 30;
    var iw = W - padL - padR, ih = H - padT - padB;
    var max = Math.max.apply(null, data.map(function (d) { return d.sales; })) || 1;
    // 目盛りは上限を切りのいい数に
    var step = Math.pow(10, String(Math.round(max)).length - 1);
    var top = Math.ceil(max / step) * step;
    var bw = Math.max(Math.min(iw / data.length - 6, 46), 4);

    var grid = [0, 0.5, 1].map(function (p) {
      var y = padT + ih - ih * p;
      return '<line class="gl" x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '"></line>' +
             '<text class="gtxt" x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end">' +
             (p ? man(Math.round(top * p)) : "0") + "</text>";
    }).join("");

    var bars = data.map(function (d, i) {
      var x = padL + (iw / data.length) * i + (iw / data.length - bw) / 2;
      var h = d.sales ? Math.max(ih * (d.sales / top), 3) : 0;
      var y = padT + ih - h;
      return '<rect class="bar' + (d.sales ? "" : " dim") + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) +
        '" width="' + bw.toFixed(1) + '" height="' + (h || 2).toFixed(1) + '" rx="3"' +
        ' data-i="' + i + '"></rect>';
    }).join("");

    // 日付ラベルは詰まらないよう間引く
    var everyN = Math.ceil(data.length / 12);
    var labels = data.map(function (d, i) {
      if (i % everyN !== 0 && i !== data.length - 1) return "";
      var x = padL + (iw / data.length) * i + (iw / data.length) / 2;
      var t = d.business_date.slice(5).replace("-", "/");
      return '<text class="gtxt" x="' + x.toFixed(1) + '" y="' + (H - 10) +
        '" text-anchor="middle">' + t + "</text>";
    }).join("");

    box.innerHTML =
      '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="日別の売上">' +
      grid + bars + labels + "</svg>" +
      '<div class="tip" id="tip"></div>';

    var tip = $("tip");
    box.querySelectorAll("rect.bar").forEach(function (rect) {
      rect.addEventListener("mouseenter", function () {
        var d = data[Number(rect.dataset.i)];
        tip.innerHTML = mdw(d.business_date) + "<b>" + yen(d.sales) + "</b>" +
          (d.visits ? d.visits + "組　" + d.guests + "名　客単価 " + yen(d.per_guest)
                    : "営業なし");
        var r = rect.getBoundingClientRect(), b = box.getBoundingClientRect();
        tip.style.left = (r.left - b.left + r.width / 2) + "px";
        tip.style.top = (r.top - b.top) + "px";
        tip.style.opacity = 1;
      });
      rect.addEventListener("mouseleave", function () { tip.style.opacity = 0; });
    });
  }

  /* -------------------------------------------------------------- 横バー */

  function drawBars(id, rows) {
    var box = $(id);
    if (!rows.length || !rows[0].value) {
      box.innerHTML = '<div class="empty" style="padding:16px 0">データがありません。</div>';
      return;
    }
    var max = Math.max.apply(null, rows.map(function (r) { return r.value; })) || 1;
    box.innerHTML = rows.map(function (r) {
      return '<div class="hb"' + (r.act ? ' data-act="' + r.act + '" style="cursor:pointer" title="押すと内訳が出ます"' : "") + '><span class="nm">' +
        esc(r.name) + (r.act ? ' <span style="color:var(--muted);font-size:11px">▸</span>' : "") + "</span>" +
        '<span class="tr"><span class="fl" style="width:' +
          Math.max((r.value / max) * 100, 1).toFixed(1) + '%"></span></span>' +
        '<span class="vl">' + yen(r.value) +
          (r.note ? '<br><span style="font-size:11px">' + esc(r.note) + "</span>" : "") +
        "</span></div>";
    }).join("");
  }

  /* -------------------------------------------------------------- 表 */

  function renderCustomers(rows) {
    if (!rows.length) {
      $("custTable").innerHTML = "<tr><td style='color:var(--muted)'>この期間の来店がありません。</td></tr>";
      return;
    }
    $("custTable").innerHTML =
      "<tr><th>お客様</th><th class='num'>来店</th><th class='num'>売上</th>" +
      "<th class='num'>1回あたり</th><th class='num'>最終来店</th></tr>" +
      rows.map(function (r) {
        return "<tr><td>" + esc(r.name) + "</td>" +
          "<td class='num'>" + r.visits + " 回</td>" +
          "<td class='num'>" + yen(r.sales) + "</td>" +
          "<td class='num'>" + yen(r.per_visit) + "</td>" +
          "<td class='num'>" + mdw(r.last_visit) + "</td></tr>";
      }).join("");
  }

  function renderDailyTable() {
    var rows = S.daily.filter(function (d) { return d.visits > 0; });
    if (!rows.length) {
      $("dailyTable").innerHTML = "<tr><td style='color:var(--muted)'>この期間に売上がありません。</td></tr>";
      return;
    }
    $("dailyTable").innerHTML =
      "<tr><th>営業日</th><th class='num'>組</th><th class='num'>人数</th><th class='num'>売上</th>" +
      "<th class='num'>客単価</th><th class='num'>現金</th><th class='num'>カード</th>" +
      "<th class='num'>売掛</th><th>締め</th><th></th></tr>" +
      rows.map(function (d) {
        return "<tr class='day-row' data-day='" + d.business_date + "' style='cursor:pointer' title='内訳を見る'>" +
          "<td>" + mdw(d.business_date) + "</td>" +
          "<td class='num'>" + d.visits + "</td>" +
          "<td class='num'>" + d.guests + "</td>" +
          "<td class='num' style='font-weight:600'>" + yen(d.sales) + "</td>" +
          "<td class='num'>" + yen(d.per_guest) + "</td>" +
          "<td class='num'>" + yen(d.cash) + "</td>" +
          "<td class='num'>" + yen(d.card) + "</td>" +
          "<td class='num'>" + (d.credit ? yen(d.credit) : "—") + "</td>" +
          "<td>" + (d.closed ? '<span class="tag settled">済</span>'
                             : '<span class="tag open">未</span>') + "</td>" +
          "<td><button class='btn ghost' style='padding:5px 12px'>詳細</button></td></tr>";
      }).join("");
    Array.prototype.forEach.call($("dailyTable").querySelectorAll("tr.day-row"), function (tr) {
      tr.addEventListener("click", function () { dayDetail(tr.dataset.day); });
    });
  }

  /* -------------------------------- その場で内訳（キャスト別・種類別を押したとき） */

  function md(iso) { return String(iso).slice(5).replace("-", "/"); }
  function hmin(m) { return Math.floor(m / 60) + "時間" + (m % 60 ? (m % 60) + "分" : ""); }
  var SP = "font-weight:700";

  function castDetail(castId) {
    sb.rpc("night_sales_cast_detail", { p_cast: castId, p_from: S.from, p_to: S.to }).then(function (q) {
      if (q.error) { fail(q.error); return; }
      var d = q.data || {};
      var sales = d.visits.reduce(function (a, v) { return a + v.share; }, 0);
      var back = d.items.reduce(function (a, i) { return a + i.back; }, 0);
      var mins = d.days.reduce(function (a, x) { return a + x.minutes; }, 0);
      var allw = d.allowances.reduce(function (a, x) { return a + x.amount; }, 0);
      var sec = function (t) { return "<h3 style='font-size:13px;color:var(--gold);margin:16px 0 6px'>" + t + "</h3>"; };
      var none = "<p style='color:var(--muted);font-size:12.5px'>ありません。</p>";
      modal("<h2 style='margin-top:0'>" + esc(d.name) + " さんの内訳　" + md(S.from) + "〜" + md(S.to) + "</h2>" +
        "<div style='font-size:13.5px'>個人売上 <span style='" + SP + "'>" + yen(sales) + "</span>　指名 <span style='" + SP + "'>" + d.visits.length +
          "</span> 卓　注文のバック <span style='" + SP + "'>" + yen(back) + "</span>　手当 <span style='" + SP + "'>" + yen(allw) +
          "</span>　勤務 <span style='" + SP + "'>" + d.days.length + "</span> 日 " + hmin(mins) + "</div>" +
        "<p style='color:var(--muted);font-size:12px;margin:4px 0 0'>個人売上は、指名の卓の小計を指名の人数で割ったものです。バックの確定額（達成率での上乗せ・予備バック）は給与の画面で見られます。</p>" +
        sec("指名の卓（個人売上の根拠）") +
        (d.visits.length ? "<div class='scroll'><table class='list' style='font-size:12.5px'><tr><th>日</th><th>卓</th><th>お客様</th><th>入店</th><th class='num'>小計</th><th class='num'>指名の人数</th><th class='num'>取り分</th><th></th></tr>" +
          d.visits.map(function (v) {
            return "<tr><td>" + md(v.date) + "</td><td>" + esc(v.table_no || "—") + "</td><td>" + esc(v.guest || "") + "</td><td>" + (v["in"] || "") + "</td>" +
              "<td class='num'>" + yen(v.subtotal) + "</td><td class='num'>" + v.people + "人</td><td class='num' style='" + SP + "'>" + yen(v.share) + "</td>" +
              "<td><button class='btn ghost' style='padding:4px 10px' data-day='" + v.date + "'>伝票</button></td></tr>";
          }).join("") + "</table></div>" : none) +
        sec("バックの付いた注文") +
        (d.items.length ? "<div class='scroll'><table class='list' style='font-size:12.5px'><tr><th>日</th><th>卓</th><th>種類</th><th>品目</th><th class='num'>数</th><th class='num'>金額</th><th class='num'>バック</th></tr>" +
          d.items.map(function (i) {
            return "<tr><td>" + md(i.date) + "</td><td>" + esc(i.table_no || "—") + (i.free ? " <small style='color:var(--muted)'>フリー</small>" : "") + "</td><td>" + esc(i.label) + "</td><td>" + esc(i.name) + "</td>" +
              "<td class='num'>" + i.quantity + "</td><td class='num'>" + yen(i.amount) + "</td><td class='num' style='" + SP + "'>" + yen(i.back) + "</td></tr>";
          }).join("") + "</table></div>" +
          "<p style='color:var(--muted);font-size:12px'>指名の卓の注文は、金額・バックとも指名の人数で割ったぶんです。</p>" : none) +
        sec("勤務した日と時間") +
        (d.days.length ? "<div class='scroll'><table class='list' style='font-size:12.5px'><tr><th>日</th><th>出勤</th><th>退勤</th><th class='num'>勤務時間</th></tr>" +
          d.days.map(function (x) {
            return "<tr><td>" + md(x.date) + "</td><td>" + (x["in"] || "—") + "</td><td>" + (x.out || "<span style='color:var(--bad)'>退勤なし</span>") + "</td><td class='num'>" + (x.minutes ? hmin(x.minutes) : "—") + "</td></tr>";
          }).join("") + "</table></div>" : none) +
        (d.allowances.length ? sec("手当（22時IN など）") + "<div class='scroll'><table class='list' style='font-size:12.5px'>" +
          d.allowances.map(function (x) {
            return "<tr><td>" + md(x.date) + "</td><td>" + esc(x.name) + "</td><td><small style='color:var(--muted)'>" + esc(x.memo || "") + "</small></td><td class='num'>" + yen(x.amount) + "</td></tr>";
          }).join("") + "</table></div>" : "") +
        "<div class='row' style='margin-top:14px'><a class='btn ghost' style='text-decoration:none' href='payroll.html#cast=" + castId + "&from=" + S.from + "&to=" + S.to + "'>給与の内訳へ</a>" +
        "<button class='btn ghost' id='m_close' style='flex:1'>閉じる</button></div>",
        function (root) {
          root.querySelector("#m_close").addEventListener("click", closeModal);
          Array.prototype.forEach.call(root.querySelectorAll("button[data-day]"), function (b) {
            b.addEventListener("click", function () { dayDetail(b.dataset.day); });
          });
        });
    });
  }

  function catDetail(cat) {
    sb.rpc("night_sales_menu", { p_store: S.store.id, p_from: S.from, p_to: S.to, p_category: cat || null }).then(function (q) {
      if (q.error) { fail(q.error); return; }
      var rows = q.data || [];
      var tq = rows.reduce(function (a, r) { return a + r.quantity; }, 0), ta = rows.reduce(function (a, r) { return a + r.amount; }, 0);
      modal("<h2 style='margin-top:0'>" + esc(cat && rows[0] ? rows[0].label : "すべての品目") + "　" + md(S.from) + "〜" + md(S.to) + "</h2>" +
        "<div class='row' style='gap:6px;margin-bottom:8px'><button class='btn ghost' style='padding:5px 12px' id='c_all'>すべての品目</button></div>" +
        "<div class='scroll'><table class='list' style='font-size:13px'><tr>" + (cat ? "" : "<th>種類</th>") + "<th>品目</th><th class='num'>数</th><th class='num'>金額</th><th class='num'>卓</th></tr>" +
        rows.map(function (r) {
          return "<tr>" + (cat ? "" : "<td>" + esc(r.label) + "</td>") + "<td>" + esc(r.name) + "</td><td class='num' style='" + SP + "'>" + r.quantity +
            "</td><td class='num'>" + yen(r.amount) + "</td><td class='num'>" + r.visits + "</td></tr>";
        }).join("") +
        "<tr style='" + SP + "'><td" + (cat ? "" : " colspan='2'") + ">合計</td><td class='num'>" + tq + "</td><td class='num'>" + yen(ta) + "</td><td></td></tr></table></div>" +
        "<div class='row' style='margin-top:12px'><button class='btn ghost' id='m_close' style='flex:1'>閉じる</button></div>",
        function (root) {
          root.querySelector("#m_close").addEventListener("click", closeModal);
          root.querySelector("#c_all").addEventListener("click", function () { catDetail(null); });
        });
    });
  }

  ["catBars", "castBars"].forEach(function (id) {
    $(id).addEventListener("click", function (e) {
      var el = e.target;
      while (el && el !== this && !(el.dataset && el.dataset.act)) el = el.parentNode;
      if (!el || !el.dataset || !el.dataset.act) return;
      var a = el.dataset.act.split(":");
      if (a[0] === "cast") castDetail(a[1]); else catDetail(a[1]);
    });
  });

  /* ------------------------------------------------ 日ごとの内訳（卓ごと） */

  function modal(html, onReady) {
    var root = $("modalRoot");
    root.innerHTML = '<div class="modal"><div class="box" style="max-width:960px">' + html + "</div></div>";
    var wrap = root.firstChild;
    wrap.addEventListener("click", function (e) { if (e.target === wrap) closeModal(); });
    if (onReady) onReady(root);
  }
  function closeModal() { $("modalRoot").innerHTML = ""; }

  function dayDetail(day) {
    modal("<h2 style='margin-top:0'>" + mdw(day) + " の売上の詳細</h2>" +
      "<div id='dayVisits'></div>" +
      "<div class='row' style='margin-top:12px'><button class='btn ghost' id='m_close' style='flex:1'>閉じる</button></div>",
      function (root) {
        root.querySelector("#m_close").addEventListener("click", closeModal);
        window.DANDORI_SALESDETAIL.render(root.querySelector("#dayVisits"), {
          sb: sb, store: S.store, date: day,
          onChange: function (r) {
            toast((r && r.message) || "消しました", "ok");
            load(S.from, S.to);
          }
        });
      });
  }


  /* -------------------------------------------------------------- CSV */

  $("csvBtn").addEventListener("click", function () {
    var head = ["営業日", "組数", "人数", "売上", "客単価", "現金", "カード", "売掛",
                "サービス料", "消費税", "値引き", "日締め"];
    var lines = [head.join(",")].concat(S.daily.map(function (d) {
      return [d.business_date, d.visits, d.guests, d.sales, d.per_guest, d.cash, d.card,
              d.credit, d.service, d.tax, d.discount, d.closed ? "済" : "未"].join(",");
    }));
    // Excel が文字化けしないよう BOM を付けます
    var blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "売上_" + S.store.name + "_" + S.from + "_" + S.to + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });

  /* -------------------------------------------------------------- 起動 */

  sb.auth.onAuthStateChange(function (ev) {
    if (ev === "SIGNED_OUT") showLogin();
  });

  boot();
})();
