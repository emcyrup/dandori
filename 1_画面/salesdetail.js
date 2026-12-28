/* ============================================================================
   ナイトだんどり / 売上の詳細（その日の伝票ごとの内訳）
   salesdetail.js   置き場所： サイトのルート（sales.html・close.html から読みこみ）

     DANDORI_SALESDETAIL.render(el, { sb, store, date, onChange })
       → el の中に、その日の伝票（卓ごと）の明細・支払い・ついたキャストを出す（ES5）
       ・会計ずみの伝票には「領収書」（receipt.js があれば）
       ・店長には「この伝票を消す」（試しの売上の削除など）
   ============================================================================ */
(function () {
  "use strict";
  var PAY = { cash: "現金", card: "カード", credit: "売掛", other: "その他" };
  var CAT = { set: "セット", extension: "延長", nomination: "指名", douhan: "同伴", drink: "ドリンク",
              bottle: "ボトル", champagne: "シャンパン", food: "フード", other: "その他" };
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function yen(n) { return "¥" + (Number(n) || 0).toLocaleString("ja-JP"); }
  function hm(iso) {
    return iso ? new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) : "";
  }
  function isBoss() {
    var P = window.DANDORI_PERM;
    return !!(P && P.role === "owner");
  }

  function render(el, o) {
    if (!el) return;
    el.innerHTML = "<p style='color:var(--muted)'>読みこんでいます…</p>";
    o.sb.rpc("night_sales_visits", { p_store: o.store.id, p_date: o.date }).then(function (q) {
      if (q.error) { el.innerHTML = "<p style='color:var(--bad)'>" + esc(q.error.message) + "</p>"; return; }
      var list = q.data || [];
      var closed = list.filter(function (v) { return v.status === "closed"; });
      var total = closed.reduce(function (a, v) { return a + v.total; }, 0);
      var guests = closed.reduce(function (a, v) { return a + (v.head_count || 0); }, 0);

      // 種類ごとの合計（その日）
      var byCat = {}, catOrder = [];
      closed.forEach(function (v) {
        v.items.forEach(function (i) {
          if (!byCat[i.category]) { byCat[i.category] = 0; catOrder.push(i.category); }
          byCat[i.category] += i.amount;
        });
      });

      var NW = "white-space:nowrap;display:inline-block;margin-right:16px";
      var head = "<div style='margin-bottom:8px;font-size:14px'>" +
        "<span style='" + NW + "'><span style='font-weight:700'>" + closed.length + "</span> 組　<span style='font-weight:700'>" + guests + "</span> 名</span>" +
        "<span style='" + NW + "'>合計 <span style='font-weight:700'>" + yen(total) + "</span></span>" +
        (list.length > closed.length ? "<span style='" + NW + ";color:var(--warn)'>会計前 " + (list.length - closed.length) + " 卓</span>" : "") +
        "</div>" +
        (catOrder.length ? "<div style='display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px'>" +
          catOrder.map(function (c) {
            return "<span class='tag' style='font-size:12px'>" + esc(CAT[c] || c) + " " + yen(byCat[c]) + "</span>";
          }).join("") + "</div>" : "");

      if (!list.length) { el.innerHTML = "<p style='color:var(--muted)'>この日の伝票はありません。</p>"; return; }

      el.innerHTML = head + list.map(function (v) {
        return "<details class='panel' style='margin-bottom:8px;padding:10px 14px'>" +
          "<summary style='cursor:pointer;list-style:none'>" +
            "<div class='row' style='justify-content:space-between;flex-wrap:wrap;gap:6px'>" +
              "<div><span style='font-weight:700'>" + esc(v.table_no || "—") + "</span>　" + esc(v.guest || "") + "　" + v.head_count + "名　" +
                "<span style='color:var(--muted);font-size:12px'>" + hm(v.entered_at) + "〜" + hm(v.closed_at) +
                "　" + (v.casts ? "指名：" + esc(v.casts) : "フリー卓") + "</span>" +
                (v.status === "open" ? " <span class='tag open'>会計前</span>" : "") + "</div>" +
              "<div style='font-weight:700'>" + yen(v.total) + " <span style='color:var(--muted);font-size:11px;font-weight:400'>▾ 明細</span></div>" +
            "</div></summary>" +
          "<table class='list' style='margin-top:8px;font-size:12.5px'>" +
            v.items.map(function (i) {
              return "<tr><td><span style='color:var(--muted);font-size:11px'>" + esc(CAT[i.category] || i.category) + "</span> " +
                esc(i.name) + (i.cast ? " <small style='color:var(--muted)'>（バック：" + esc(i.cast) + "）</small>" : "") + "</td>" +
                "<td class='num'>" + i.quantity + "</td><td class='num'>" + yen(i.amount) + "</td></tr>";
            }).join("") +
            "<tr><td>小計</td><td></td><td class='num'>" + yen(v.subtotal) + "</td></tr>" +
            (v.service_charge ? "<tr><td>サービス料</td><td></td><td class='num'>" + yen(v.service_charge) + "</td></tr>" : "") +
            (v.tax ? "<tr><td>消費税</td><td></td><td class='num'>" + yen(v.tax) + "</td></tr>" : "") +
            (v.discount ? "<tr><td>値引き</td><td></td><td class='num'>−" + yen(v.discount) + "</td></tr>" : "") +
            (v.round_adj ? "<tr><td>端数調整</td><td></td><td class='num'>" + yen(v.round_adj) + "</td></tr>" : "") +
            "<tr><td><span style='font-weight:700'>合計</span></td><td></td><td class='num'><span style='font-weight:700'>" + yen(v.total) + "</span></td></tr>" +
            (v.payments.length ? "<tr><td colspan='3' style='color:var(--muted)'>支払い：" +
              v.payments.map(function (p) { return (PAY[p.method] || p.method) + " " + yen(p.amount); }).join("／") + "</td></tr>" : "") +
          "</table>" +
          "<div class='row' style='justify-content:flex-end;gap:6px;margin-top:6px'>" +
            (v.status === "closed" && window.DANDORI_RECEIPT
              ? "<button class='btn ghost' style='padding:6px 12px' data-rc='" + v.id + "'>領収書</button>" : "") +
            (isBoss() ? "<button class='btn ghost' style='padding:6px 12px' data-vfix='" + v.id + "'>注文・付け先を直す</button>" : "") +
            (isBoss() || v.status === "open"
              ? "<button class='btn ghost danger' style='padding:6px 12px' data-vdel='" + v.id + "'>この伝票を消す</button>" : "") +
          "</div><div data-fixbox='" + v.id + "'>" +
          "</div></details>";
      }).join("");

      Array.prototype.forEach.call(el.querySelectorAll("button[data-rc]"), function (b) {
        b.addEventListener("click", function () {
          var v = list.filter(function (x) { return x.id === b.dataset.rc; })[0];
          var to = window.prompt("領収書の宛名", v.guest ? v.guest + " 様" : "上様");
          if (to === null) return;
          window.DANDORI_RECEIPT.open({ store: o.store, visit: v, items: v.items, to: to.trim() || "上様" });
        });
      });
      /*  付け先を直す（店長だけ）：指名キャストの入れ替え／フリー卓の注文のバック先 */
      Array.prototype.forEach.call(el.querySelectorAll("button[data-vfix]"), function (b) {
        b.addEventListener("click", function () {
          var v = list.filter(function (x) { return x.id === b.dataset.vfix; })[0];
          var box = el.querySelector("[data-fixbox='" + v.id + "']");
          if (box.innerHTML) { box.innerHTML = ""; return; }
          Promise.all([
            o.sb.from("night_cast").select("id,name,is_active").eq("store_id", o.store.id).order("name"),
            o.sb.from("night_menu").select("id,name,category,unit_price,service_apply,tax_apply,is_active,sort_order")
              .eq("store_id", o.store.id).eq("is_active", true).order("sort_order")
          ]).then(function (qq) {
            var qc = qq[0], menus = (qq[1].data || []);
            /*  品目を直す候補：料金マスタの全部（同じ金額のものを先に）。金額がちがえば、合計と受け取り額も直る */
            var candidates = function (i) {
              var all = menus.filter(function (m) { return m.id !== i.menu_id; });
              var same = all.filter(function (m) { return m.unit_price * i.quantity === i.amount; });
              var diff = all.filter(function (m) { return m.unit_price * i.quantity !== i.amount; });
              return same.concat(diff);
            };
            var fixable = v.items.filter(function (i) { return i.id && candidates(i).length; });
            var casts = (qc.data || []).filter(function (c) { return c.is_active || (v.cast_ids || []).indexOf(c.id) >= 0; });
            var picked = (v.cast_ids || []).slice();
            var named = picked.length > 0;
            var backItems = named ? [] : v.items.filter(function (i) { return i.id; });
            box.innerHTML = "<div style='border:1px solid var(--gold);border-radius:10px;padding:12px;margin-top:8px'>" +
              "<div style='font-weight:700;margin-bottom:4px'>注文・付け先を直す</div>" +
              "<p style='color:var(--muted);font-size:12px;margin:0 0 8px'>指名キャストやバック先を直しても、金額は変わりません。品目を金額のちがうものに直したときだけ、合計と受け取り額が変わります。直した記録は残ります。</p>" +
              "<div style='font-size:12.5px;color:var(--muted)'>指名キャスト（選ばなければフリー卓。だれの売上にもなりません）</div>" +
              "<div data-chips style='display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px'>" +
                casts.map(function (c) {
                  return "<button type='button' class='chip" + (picked.indexOf(c.id) >= 0 ? " on" : "") + "' data-c='" + c.id + "'>" + esc(c.name) + "</button>";
                }).join("") + "</div>" +
              (backItems.length ? "<div style='font-size:12.5px;color:var(--muted)'>フリー卓：注文ごとのバック先（指名キャストを選んだ場合は使いません）</div>" +
                "<table class='list' style='font-size:12.5px;margin:4px 0 10px'>" + backItems.map(function (i) {
                  return "<tr><td>" + esc(i.name) + " <span style='color:var(--muted)'>" + yen(i.amount) + "</span></td><td><select data-item='" + i.id + "' data-was='" + (i.cast_id || "") + "'>" +
                    "<option value=''>バックなし</option>" + casts.map(function (c) {
                      return "<option value='" + c.id + "'" + (i.cast_id === c.id ? " selected" : "") + ">" + esc(c.name) + "</option>";
                    }).join("") + "</select></td></tr>";
                }).join("") + "</table>" : "") +
              "<div style='font-size:12.5px;color:var(--muted)'>品目を直す（打ちまちがい。" +
                (v.status === "open" ? "合計は計算し直されます" : "金額がちがう品目に直すと、合計と受け取り額も直ります") + "）</div>" +
              (fixable.length ? "<table class='list' style='font-size:12.5px;margin:4px 0 10px'>" + fixable.map(function (i) {
                  return "<tr><td>" + esc(i.name) + " <span style='color:var(--muted)'>" + i.quantity + "　" + yen(i.amount) + "</span></td><td><select data-menufix='" + i.id + "'>" +
                    "<option value=''>そのまま</option>" + candidates(i).map(function (m) {
                      var d = m.unit_price * i.quantity - i.amount;
                      return "<option value='" + m.id + "' data-diff='" + d + "'>→ " + esc((CAT[m.category] || m.category) + "／" + m.name) + "（" + yen(m.unit_price) +
                        (d ? "・差 " + (d > 0 ? "+" : "−") + yen(Math.abs(d)) : "・同じ金額") + "）</option>";
                    }).join("") + "</select></td></tr>";
                }).join("") + "</table>"
                : "<p style='color:var(--muted);font-size:12px;margin:4px 0 10px'>直せる注文がありません。</p>") +
              (v.status === "open" ? "" :
                "<div data-paybox style='display:none;margin:0 0 10px;font-size:12.5px'>金額が変わります。差額（サービス料・端数調整こみ）の受け取り・お返しは " +
                "<select data-pay><option value='cash'>現金</option><option value='card'>カード</option></select> で調整します。" +
                "その日を締めてあれば、締めは外れます。</div>") +
              "<input data-note placeholder='理由（任意。例：入力まちがい／がんばったので付ける）' style='width:100%;margin-bottom:8px'>" +
              "<div class='row' style='gap:6px;justify-content:flex-end'><button class='btn ghost' data-no style='padding:6px 12px'>やめる</button>" +
              "<button class='btn primary' data-ok style='padding:6px 16px'>この内容で直す</button></div></div>";
            Array.prototype.forEach.call(box.querySelectorAll("[data-c]"), function (c) {
              c.addEventListener("click", function () {
                var k = picked.indexOf(c.dataset.c);
                if (k >= 0) picked.splice(k, 1); else picked.push(c.dataset.c);
                c.classList.toggle("on", k < 0);
              });
            });
            box.querySelector("[data-no]").addEventListener("click", function () { box.innerHTML = ""; });
            /*  金額のちがう品目を選んだら、差額の支払い方法を出す */
            var payBox = box.querySelector("[data-paybox]");
            Array.prototype.forEach.call(box.querySelectorAll("select[data-menufix]"), function (s) {
              s.addEventListener("change", function () {
                if (!payBox) return;
                var any = Array.prototype.some.call(box.querySelectorAll("select[data-menufix]"), function (x) {
                  var op = x.options[x.selectedIndex];
                  return x.value && op && Number(op.getAttribute("data-diff")) !== 0;
                });
                payBox.style.display = any ? "" : "none";
              });
            });
            box.querySelector("[data-ok]").addEventListener("click", function () {
              var note = box.querySelector("[data-note]").value.trim() || null;
              var same = picked.length === (v.cast_ids || []).length && picked.every(function (x) { return (v.cast_ids || []).indexOf(x) >= 0; });
              /*  1. 品目 → 2. 指名キャスト → 3. フリー卓のバック先 の順に直す */
              var jobs = Promise.resolve({}), fixMsgs = [];
              Array.prototype.forEach.call(box.querySelectorAll("select[data-menufix]"), function (s) {
                if (!s.value) return;
                jobs = jobs.then(function (r0) {
                  if (r0 && r0.error) return r0;
                  var pb = box.querySelector("[data-pay]");
                  return o.sb.rpc("night_item_fix_menu", { p_item: s.dataset.menufix, p_menu: s.value, p_note: note,
                    p_pay: (v.status !== "open" && pb) ? pb.value : null }).then(function (rr) {
                      if (!rr.error && rr.data && rr.data.message) fixMsgs.push(rr.data.message);
                      return rr;
                    });
                });
              });
              jobs = jobs.then(function (r0) {
                if (r0 && r0.error) return r0;
                if (same) return r0 || {};
                return o.sb.rpc("night_visit_fix_casts", { p_visit: v.id, p_casts: picked, p_note: note });
              });
              jobs.then(function (r1) {
                if (r1 && r1.error) { window.alert(r1.error.message); return null; }
                var msg = r1 && r1.data && r1.data.message;
                if (fixMsgs.length) msg = fixMsgs.concat(msg && fixMsgs.indexOf(msg) < 0 ? [msg] : []).join("／");
                if (picked.length) return msg || "直しました";
                var sels = Array.prototype.filter.call(box.querySelectorAll("select[data-item]"), function (s) { return s.value !== s.dataset.was; });
                var chain = Promise.resolve(msg || "直しました");
                sels.forEach(function (s) {
                  chain = chain.then(function (m0) {
                    if (m0 === null) return null;
                    return o.sb.rpc("night_item_fix_cast", { p_item: s.dataset.item, p_cast: s.value || null, p_note: note }).then(function (r2) {
                      if (r2.error) { window.alert(r2.error.message); return null; }
                      return m0;
                    });
                  });
                });
                return chain;
              }).then(function (m) {
                if (m === null) return;
                render(el, o);
                if (o.onChange) o.onChange({ message: m });
              });
            });
          });
        });
      });

      Array.prototype.forEach.call(el.querySelectorAll("button[data-vdel]"), function (b) {
        b.addEventListener("click", function () {
          var v = list.filter(function (x) { return x.id === b.dataset.vdel; })[0];
          if (!window.confirm((v.table_no || "") + "　" + yen(v.total) + " の伝票を消します。注文・支払いも消え、元に戻せません。" +
              (v.status === "closed" ? "その日を締めてあれば締めは外れます。" : "") + "よろしいですか？")) return;
          o.sb.rpc("night_visit_delete", { p_visit: v.id }).then(function (q2) {
            if (q2.error) { window.alert(q2.error.message); return; }
            render(el, o);
            if (o.onChange) o.onChange(q2.data);
          });
        });
      });
    });
  }

  window.DANDORI_SALESDETAIL = { render: render };
})();
