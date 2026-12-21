import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import {
  Link as LinkIcon,
  Image as ImageIcon,
  X,
  Pencil,
  Check,
  ExternalLink,
  Ticket,
  Clock,
  ArrowUpDown,
  ScanLine,
  Send,
  RefreshCw,
  Search,
} from "lucide-react";
import {
  scanBarcodeWithCrop,
  scanText,
  detectStoreFromBarcode,
  extractExpiryDate,
  extractBarcodeNumberGuess,
  normalizeStoreKey,
} from "./scan.js";
import {
  subscribeCoupons,
  saveCouponToCloud,
  deleteCouponFromCloud,
  compressImageForStorage,
} from "./cloudStore.js";
import { handoffImageToGoogleLens, selectLensImage } from "./lensSearch.js";
import { sortCouponsByProduct } from "./couponSort.js";
import { findDuplicateCoupon } from "./couponDuplicate.js";
import { takePendingLineScanIds } from "./lineAutoScan.js";

/* ---------------------------------------------------------
   フォント読み込み（やわらかい丸ゴシックの世界観に寄せる）
--------------------------------------------------------- */
function useFonts() {
  useEffect(() => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href =
      "https://fonts.googleapis.com/css2?family=Zen+Maru+Gothic:wght@500;700;900&family=M+PLUS+Rounded+1c:wght@400;500;700;800&display=swap";
    document.head.appendChild(link);
    return () => document.head.removeChild(link);
  }, []);
}

// クーポン詳細シートの高さと画面上端の位置。
// スマホの vh はURLバーが引っ込んだ状態の高さを指すため、90vh だと
// 実際に見えている範囲をはみ出し、シートの上端がURLバーの裏に隠れてしまう。
// いま見えている高さを表す dvh を使い、未対応の端末には vh を残す。
// 上端へ寄せつつ、iPhoneのノッチとホームバーを避けるぶんだけ高さを引く。
function useSheetStyles() {
  useEffect(() => {
    const style = document.createElement("style");
    style.textContent = [
      ".sheet {",
      // 余白込みで高さを制限する。既定(content-box)だと上下パディングのぶん
      // 指定より背が高くなり、画面上端との余裕がほとんど残らない。
      "  box-sizing: border-box;",
      "  max-height: calc(100vh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));",
      "  max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));",
      "  padding-bottom: 28px;",
      "  padding-bottom: calc(28px + env(safe-area-inset-bottom));",
      "}",
      "@keyframes coupon-page-leave-next {",
      "  from { transform: translate3d(0, 0, 0); opacity: 1; }",
      "  to { transform: translate3d(-24%, 0, 0); opacity: 0.2; }",
      "}",
      "@keyframes coupon-page-leave-prev {",
      "  from { transform: translate3d(0, 0, 0); opacity: 1; }",
      "  to { transform: translate3d(24%, 0, 0); opacity: 0.2; }",
      "}",
      "@keyframes coupon-page-enter-next {",
      "  from { transform: translate3d(58%, 0, 0); opacity: 0.25; }",
      "  to { transform: translate3d(0, 0, 0); opacity: 1; }",
      "}",
      "@keyframes coupon-page-enter-prev {",
      "  from { transform: translate3d(-58%, 0, 0); opacity: 0.25; }",
      "  to { transform: translate3d(0, 0, 0); opacity: 1; }",
      "}",
      "@keyframes coupon-page-leave-used {",
      "  from { transform: translate3d(0, 0, 0); opacity: 1; }",
      "  to { transform: translate3d(0, -32%, 0); opacity: 0.15; }",
      "}",
      "@keyframes coupon-page-enter-used {",
      "  from { transform: translate3d(0, 48%, 0); opacity: 0.2; }",
      "  to { transform: translate3d(0, 0, 0); opacity: 1; }",
      "}",
      ".coupon-page-leave-next { animation: coupon-page-leave-next 130ms ease-in both; pointer-events: none; }",
      ".coupon-page-leave-prev { animation: coupon-page-leave-prev 130ms ease-in both; pointer-events: none; }",
      ".coupon-page-leave-used { animation: coupon-page-leave-used 130ms ease-in both; pointer-events: none; }",
      ".coupon-page-enter-next { animation: coupon-page-enter-next 240ms cubic-bezier(.2,.8,.2,1) both; }",
      ".coupon-page-enter-prev { animation: coupon-page-enter-prev 240ms cubic-bezier(.2,.8,.2,1) both; }",
      ".coupon-page-enter-used { animation: coupon-page-enter-used 240ms cubic-bezier(.2,.8,.2,1) both; }",
      "@media (prefers-reduced-motion: reduce) {",
      "  .coupon-page-leave-next, .coupon-page-leave-prev, .coupon-page-leave-used,",
      "  .coupon-page-enter-next, .coupon-page-enter-prev, .coupon-page-enter-used { animation: none !important; }",
      "}",
      "@media (max-width: 359px) {",
      "  .family-portal-link { width: 40px; padding: 0 !important; }",
      "  .family-portal-label { display: none; }",
      "}",
    ].join("\n");
    document.head.appendChild(style);
    return () => document.head.removeChild(style);
  }, []);
}

/* ---------------------------------------------------------
   デザイントークン
--------------------------------------------------------- */
const COLORS = {
  paper: "#FFF6F2",
  paperDark: "#FBE9E2",
  ink: "#5B4A48",
  muted: "#B7938E",
  forest: "#E28CA0",
  forestSoft: "#FCE4EB",
  crimson: "#C46B7A",
  crimsonSoft: "#F6DFE4",
  amber: "#E8A15C",
  amberSoft: "#FBEAD6",
  line: "#F0D9D2",
};

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

const STORAGE_KEY = "coupons:list";

// ビルド時にvite.config.jsのdefineで注入される「アプリの更新日」。
// 家族の端末で表示中のアプリが最新版かどうかをヘッダーで確認できるようにする。
const BUILD_DATE = typeof __BUILD_DATE__ !== "undefined" ? __BUILD_DATE__ : "";

// クーポン管理から家族向けサイトへすぐ戻れるよう、ヘッダーに固定リンクを置く。
const FAMILY_PORTAL_URL = "https://tomifufu-family-home.aorin2025.chatgpt.site";

// 期限切れ・使用済みは HIDE_AFTER_DAYS 日で一覧から非表示にし、
// DELETE_AFTER_DAYS 日まではクラウドに残す（誤操作からの復元猶予。
// 猶予期間中はFirebaseコンソールから復元できる。将来「最近削除したもの」ビューを足す余地あり）
const HIDE_AFTER_DAYS = 2;
const DELETE_AFTER_DAYS = 30;

/* ---------------------------------------------------------
   店舗マスタ
--------------------------------------------------------- */
const STORES = [
  { key: "seven", label: "セブンイレブン", short: "セブン", color: "#C9700A", bg: "#FBE7D0" },
  { key: "lawson", label: "ローソン", short: "ローソン", color: "#0B84A5", bg: "#D9F0F5" },
  { key: "famima", label: "ファミマ", short: "ファミマ", color: "#6B8E23", bg: "#EAF3D3" },
  { key: "other", label: "その他", short: "その他", color: "#8C8368", bg: "#EFEAD9" },
];

const storeLabel = (key) => STORES.find((s) => s.key === normalizeStoreKey(key))?.label || "";
const storeColors = (key) =>
  STORES.find((s) => s.key === normalizeStoreKey(key)) || { color: "#8C8368", bg: "#EFEAD9" };

function displayName(coupon) {
  if (coupon.productName) return coupon.productName;
  if (coupon.url) {
    try {
      return new URL(coupon.url).hostname;
    } catch (e) {
      /* URLとして不正なら無視 */
    }
  }
  return "（商品名未設定）";
}

// バーコードは数字のみに揃えて比較・保存する（スキャン結果の表記ゆれで重複判定を取りこぼさないため）
function normalizeBarcode(raw) {
  return (raw || "").replace(/\D/g, "");
}

function normalizeCodeType(value) {
  return value === "qr" ? "qr" : value === "barcode" ? "barcode" : "";
}

// QRコードにはURLや英数字が入るため、数字だけに変換せず内容をそのまま保持する。
// 従来の一次元バーコードは既存どおり数字へ揃える。
function normalizeScannedCode(raw, codeType) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (normalizeCodeType(codeType) === "qr") return value;
  return normalizeBarcode(value) || value;
}

// 旧版はQR内容を数字だけへ変換し、期限や金額の数字をバーコードとして
// 保存することがあった。QR位置だけ検出できて内容を復号できない場合は、
// 以前からQRとして保存済みの値だけを維持し、旧一次元コード値は引き継がない。
function resolveQrCode(raw, existingRaw = "", existingCodeType = "") {
  const decoded = normalizeScannedCode(raw, "qr");
  if (decoded) return decoded;
  return normalizeCodeType(existingCodeType) === "qr" ? String(existingRaw || "") : "";
}

/* ---------------------------------------------------------
   日付ユーティリティ
--------------------------------------------------------- */
function daysUntil(dateStr) {
  if (!dateStr) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr);
  target.setHours(0, 0, 0, 0);
  return Math.round((target - today) / (1000 * 60 * 60 * 24));
}

function daysSince(dateStr) {
  if (!dateStr) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr);
  target.setHours(0, 0, 0, 0);
  return Math.round((today - target) / (1000 * 60 * 60 * 24));
}

function computeStatus(coupon) {
  if (coupon.status === "used") return "used";
  if (coupon.inbox) return "inbox";
  const d = daysUntil(coupon.expiresAt);
  if (d !== null && d < 0) return "expired";
  return "unused";
}

function fmtDate(dateStr) {
  if (!dateStr) return "未設定";
  const d = new Date(dateStr);
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function fmtDateShort(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

// 旧localStorageから移行したクーポンはcreatedAtを持たないことがあるため、
// updatedAtで代用し、どちらも無ければ最古（0）として扱う
function createdAtMs(coupon) {
  const raw = coupon.createdAt || coupon.updatedAt || "";
  const t = raw ? new Date(raw).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
}

// 期限切れ・使用済みから一定日数経ったクーポンは一覧・件数から隠す
// （物理削除はDELETE_AFTER_DAYSまで行わず、復元の猶予を残す）
function isHiddenByAge(coupon) {
  const status = computeStatus(coupon);
  if (status === "expired") {
    const d = daysUntil(coupon.expiresAt);
    return d !== null && d <= -HIDE_AFTER_DAYS;
  }
  if (status === "used") {
    const d = daysSince(coupon.usedAt);
    return d !== null && d >= HIDE_AFTER_DAYS;
  }
  return false;
}

/* ---------------------------------------------------------
   スタンプ（ステータスバッジ）
--------------------------------------------------------- */
function StampBadge({ status }) {
  const cfg = {
    inbox: { label: "未整理", color: COLORS.amber, bg: COLORS.amberSoft },
    unused: { label: "未使用", color: COLORS.forest, bg: COLORS.forestSoft },
    used: { label: "使用済み", color: COLORS.crimson, bg: COLORS.crimsonSoft },
    expired: { label: "期限切れ", color: COLORS.muted, bg: "#EFE2DF" },
  }[status];

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "4px 10px",
        borderRadius: 999,
        border: `1.5px dashed ${cfg.color}`,
        color: cfg.color,
        background: cfg.bg,
        fontFamily: "'M PLUS Rounded 1c', sans-serif",
        fontWeight: 700,
        fontSize: 12,
        letterSpacing: "0.05em",
        transform: status === "used" ? "rotate(-4deg)" : "none",
        whiteSpace: "nowrap",
      }}
    >
      {cfg.label}
    </span>
  );
}

/* ---------------------------------------------------------
   店舗タグ（コンビニごとに色分け）
--------------------------------------------------------- */
function StoreBadge({ store, small }) {
  if (!store) return null;
  const cfg = storeColors(store);
  // カード上（small）は「セブンイレブン」だと横幅を圧迫して期限表示が潰れるため短縮名にする
  const label = small
    ? STORES.find((s) => s.key === store)?.short || storeLabel(store)
    : storeLabel(store);
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: small ? "2px 6px" : "4px 10px",
        borderRadius: 999,
        border: `1.5px solid ${cfg.color}`,
        color: cfg.color,
        background: cfg.bg,
        fontFamily: "'M PLUS Rounded 1c', sans-serif",
        fontWeight: 700,
        fontSize: small ? 11 : 12,
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </span>
  );
}

/* ---------------------------------------------------------
   店舗選択チップ（追加・編集フォーム共通）
--------------------------------------------------------- */
function StoreChips({ value, onChange }) {
  return (
    <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
      {STORES.map((s) => {
        const active = value === s.key;
        return (
          <button
            key={s.key}
            type="button"
            onClick={() => onChange(active ? "" : s.key)}
            style={{
              padding: "8px 12px",
              borderRadius: 999,
              border: `1.5px solid ${active ? COLORS.forest : COLORS.line}`,
              background: active ? COLORS.forestSoft : "#FFF9F6",
              color: active ? COLORS.forest : COLORS.muted,
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontWeight: 700,
              fontSize: 12,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {s.short}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------
   チケット半券カード（署名要素）
--------------------------------------------------------- */
function AutoFitCouponName({ children }) {
  const ref = useRef(null);
  const text = String(children || "");

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;

    const maxFontSize = 17;
    const minFontSize = 11;
    let frame = 0;
    let disposed = false;

    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (disposed || !element.clientWidth) return;

        element.style.fontSize = `${maxFontSize}px`;
        element.style.whiteSpace = "nowrap";
        element.style.overflowWrap = "normal";
        element.style.overflow = "visible";

        if (element.scrollWidth <= element.clientWidth + 1) return;

        let low = minFontSize;
        let high = maxFontSize;
        let best = minFontSize;
        for (let i = 0; i < 8; i++) {
          const middle = (low + high) / 2;
          element.style.fontSize = `${middle}px`;
          if (element.scrollWidth <= element.clientWidth + 1) {
            best = middle;
            low = middle;
          } else {
            high = middle;
          }
        }
        element.style.fontSize = `${best}px`;

        // 11pxまで縮めても収まらない長い名前は、読める大きさを保って折り返す。
        // 省略記号には戻さないため、商品名の末尾まで必ず確認できる。
        if (element.scrollWidth > element.clientWidth + 1) {
          element.style.whiteSpace = "normal";
          element.style.overflowWrap = "anywhere";
        }
      });
    };

    fit();
    let lastWidth = element.clientWidth;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(([entry]) => {
            const width = entry?.contentRect?.width || 0;
            if (Math.abs(width - lastWidth) > 0.5) {
              lastWidth = width;
              fit();
            }
          });
    observer?.observe(element);
    window.addEventListener("resize", fit);
    document.fonts?.ready?.then(fit);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [text]);

  return (
    <div
      ref={ref}
      title={text}
      style={{
        width: "100%",
        fontFamily: "'Zen Maru Gothic', sans-serif",
        fontWeight: 700,
        fontSize: 17,
        lineHeight: 1.25,
        color: COLORS.ink,
        whiteSpace: "nowrap",
        overflow: "hidden",
      }}
    >
      {text}
    </div>
  );
}

function TicketCard({ coupon, onOpen, selected, onToggleSelect }) {
  const status = computeStatus(coupon);
  const d = daysUntil(coupon.expiresAt);
  const urgent = status === "unused" && d !== null && d <= 2;

  let dayLabel = "-";
  let dayColor = COLORS.ink;
  if (status === "expired") {
    dayLabel = "終了";
    dayColor = COLORS.muted;
  } else if (status === "used") {
    dayLabel = "済";
    dayColor = COLORS.crimson;
  } else if (status === "inbox") {
    dayLabel = d === null ? "未定" : d < 0 ? "終了" : d === 0 ? "本日" : `${d}日`;
    dayColor = COLORS.amber;
  } else if (d !== null) {
    dayLabel = d === 0 ? "本日" : `${d}日`;
    dayColor = urgent ? COLORS.crimson : COLORS.forest;
  }

  return (
    <button
      data-coupon-id={coupon.id}
      onClick={() => onOpen(coupon)}
      style={{
        display: "flex",
        width: "100%",
        textAlign: "left",
        background: selected ? COLORS.forestSoft : "#FFF9F6",
        border: selected ? `2px solid ${COLORS.forest}` : `1px solid ${COLORS.line}`,
        borderRadius: 14,
        overflow: "hidden",
        boxShadow: "0 1px 0 rgba(91,74,72,0.04)",
        cursor: "pointer",
        opacity: status === "expired" ? 0.6 : 1,
        position: "relative",
      }}
    >
      {/* 複数選択チェック（常時表示。タップしてもカードは開かず選択だけ切り替わる） */}
      <div
        role="checkbox"
        aria-checked={selected}
        aria-label={selected ? "選択を外す" : "選択する"}
        onClick={(e) => {
          e.stopPropagation();
          onToggleSelect(coupon.id);
        }}
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: 0,
          width: 44,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          zIndex: 2,
        }}
      >
        <div
          style={{
            width: 22,
            height: 22,
            borderRadius: "50%",
            border: `2px solid ${selected ? COLORS.forest : COLORS.line}`,
            background: selected ? COLORS.forest : "#FFF9F6",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {selected && <Check size={13} color="#fff" />}
        </div>
      </div>

      {/* 本体 */}
      <div
        style={{
          flex: 1,
          paddingTop: 14,
          paddingRight: 16,
          paddingBottom: 14,
          paddingLeft: 44,
          minWidth: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            {(coupon.imageDataUrl || coupon.productImageDataUrl) && <ImageIcon size={13} color={COLORS.muted} />}
            {coupon.url && <LinkIcon size={13} color={COLORS.muted} />}
          </div>
          <StampBadge status={status} />
        </div>
        <AutoFitCouponName>{displayName(coupon)}</AutoFitCouponName>
        {coupon.productNameCandidate && (
          <div
            style={{
              marginTop: 3,
              color: COLORS.amber,
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontSize: 11,
              fontWeight: 700,
              overflowWrap: "anywhere",
            }}
          >
            読取候補（未確認）: {coupon.productNameCandidate}
          </div>
        )}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            marginTop: 4,
            overflow: "hidden",
          }}
        >
          <span
            style={{
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontSize: 11,
              color: COLORS.muted,
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {/* モバイル幅でも潰れないよう、カード上は M/D の短い表記にする（詳細画面は年つき）。
                期限が省略されると使えるかどうか判断できなくなるため、この列は縮めない */}
            期限 {fmtDateShort(coupon.expiresAt) || "未設定"}
          </span>
          {fmtDateShort(coupon.createdAt || coupon.updatedAt) && (
            <span
              style={{
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontSize: 11,
                color: COLORS.muted,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              追加 {fmtDateShort(coupon.createdAt || coupon.updatedAt)}
            </span>
          )}
          <StoreBadge store={coupon.store} small />
        </div>
      </div>

      {/* 切り取り線 + ノッチ */}
      <div style={{ position: "relative", width: 0 }}>
        <div
          style={{
            position: "absolute",
            top: -1,
            bottom: -1,
            left: 0,
            borderLeft: `2px dashed ${COLORS.line}`,
          }}
        />
        <div
          style={{
            position: "absolute",
            top: -9,
            left: -9,
            width: 18,
            height: 18,
            borderRadius: "50%",
            background: "var(--page-bg, #FFF6F2)",
          }}
        />
        <div
          style={{
            position: "absolute",
            bottom: -9,
            left: -9,
            width: 18,
            height: 18,
            borderRadius: "50%",
            background: "var(--page-bg, #FFF6F2)",
          }}
        />
      </div>

      {/* 半券（残り日数） */}
      <div
        style={{
          width: 76,
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 2,
          padding: "10px 6px",
        }}
      >
        {status === "used" && (
          <div
            aria-label={`使用日 ${fmtDateShort(coupon.usedAt) || "未記録"}`}
            style={{
              color: COLORS.crimson,
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontSize: 12,
              fontWeight: 700,
              whiteSpace: "nowrap",
            }}
          >
            {fmtDateShort(coupon.usedAt) || "未記録"}
          </div>
        )}
        <div
          style={{
            fontFamily: "'M PLUS Rounded 1c', sans-serif",
            fontWeight: 600,
            fontSize: dayLabel.length > 3 ? 14 : 20,
            color: dayColor,
          }}
        >
          {dayLabel}
        </div>
        {(status === "unused" || status === "inbox") && d !== null && d >= 0 && (
          <div style={{ fontSize: 10, color: COLORS.muted, fontFamily: "'M PLUS Rounded 1c', sans-serif" }}>
            のこり
          </div>
        )}
      </div>
    </button>
  );
}

/* ---------------------------------------------------------
   とりあえず貼るだけバー（未整理へ即保存）
--------------------------------------------------------- */
function QuickAddBar({ onQuickAdd }) {
  const [url, setUrl] = useState("");

  function saveUrl() {
    const v = url.trim();
    if (!v) return;
    onQuickAdd({ sourceType: "url", url: v });
    setUrl("");
  }

  function handleFiles(e) {
    filesToDataUrls(e.target.files).then((urls) => {
      urls.forEach((imageDataUrl) => onQuickAdd({ sourceType: "screenshot", imageDataUrl }));
    });
    e.target.value = "";
  }

  return (
    <div
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        background: "#FFFDFB",
        borderTop: `1.5px solid ${COLORS.line}`,
        boxShadow: "0 -4px 16px rgba(91,74,72,0.06)",
        padding: "13px 12px",
        paddingBottom: "calc(13px + env(safe-area-inset-bottom))",
        zIndex: 30,
      }}
    >
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") saveUrl();
          }}
          placeholder="URLを貼るだけで保存できます♪"
          style={{
            flex: 1,
            minWidth: 0,
            padding: "14px 16px",
            borderRadius: 999,
            border: `1.5px solid ${COLORS.line}`,
            background: COLORS.paper,
            color: COLORS.ink,
            fontFamily: "'M PLUS Rounded 1c', sans-serif",
            fontSize: 15,
            outline: "none",
            boxSizing: "border-box",
          }}
        />
        <div style={{ position: "relative", flexShrink: 0 }}>
          <input
            type="file"
            accept="image/*"
            multiple
            onChange={handleFiles}
            aria-label="スクリーンショットをとりあえず保存"
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              opacity: 0,
              cursor: "pointer",
            }}
          />
          <span
            style={{
              ...iconBtnStyle,
              width: 52,
              height: 52,
              background: COLORS.amberSoft,
              border: `1.5px solid ${COLORS.amber}`,
            }}
          >
            <ImageIcon size={22} color={COLORS.amber} />
          </span>
        </div>
        <button
          onClick={saveUrl}
          disabled={!url.trim()}
          aria-label="保存"
          style={{
            flexShrink: 0,
            width: 52,
            height: 52,
            borderRadius: "50%",
            border: "none",
            background: url.trim() ? COLORS.forest : COLORS.line,
            color: "#FFFDFB",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: url.trim() ? "pointer" : "not-allowed",
          }}
        >
          <Send size={21} />
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------
   画像ファイル→dataURL変換（貼るだけバーの複数選択用）
--------------------------------------------------------- */
function filesToDataUrls(fileList) {
  const files = [...(fileList || [])].filter((f) => f.type?.startsWith("image/"));
  return Promise.all(
    files.map(
      (file) =>
        new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.readAsDataURL(file);
        })
    )
  );
}

/* ---------------------------------------------------------
   詳細 / 編集モーダル
--------------------------------------------------------- */
function CouponPositionBadge({ position }) {
  if (!position || position.total <= 1) return null;

  return (
    <span
      aria-live="polite"
      aria-atomic="true"
      aria-label={`全${position.total}件中 ${position.index + 1}件目`}
      style={{
        display: "inline-flex",
        alignItems: "baseline",
        gap: 4,
        minHeight: 28,
        boxSizing: "border-box",
        padding: "4px 9px",
        borderRadius: 999,
        border: `1.5px solid ${COLORS.line}`,
        background: "#FFF9F6",
        color: COLORS.ink,
        fontFamily: "'M PLUS Rounded 1c', sans-serif",
        whiteSpace: "nowrap",
      }}
    >
      <span style={{ fontSize: 10, color: COLORS.muted }}>ページ</span>
      <span style={{ fontSize: 15, fontWeight: 800 }}>{position.index + 1}</span>
      <span style={{ fontSize: 11, fontWeight: 700 }}>/ {position.total}</span>
    </span>
  );
}

function DetailModal({
  coupon,
  coupons,
  onClose,
  onUpdate,
  onDelete,
  onPrev,
  onNext,
  onMarkUsed,
  position,
  pageTransition,
}) {
  const isValueGiftCoupon = coupon.url?.startsWith("https://valuegift.jp/");
  const [editing, setEditing] = useState(
    !!coupon.inbox && !(isValueGiftCoupon && coupon.productImageDataUrl)
  );
  const [productName, setProductName] = useState(coupon.productName);
  const [productNameCandidate, setProductNameCandidate] = useState(coupon.productNameCandidate || "");
  const [url, setUrl] = useState(coupon.url || "");
  const [imageDataUrl, setImageDataUrl] = useState(coupon.imageDataUrl || null);
  const productImageDataUrl = coupon.productImageDataUrl || null;
  const [barcodeImageDataUrl, setBarcodeImageDataUrl] = useState(
    coupon.barcodeImageDataUrl || null
  );
  const [couponPreviewImageDataUrl, setCouponPreviewImageDataUrl] = useState(
    coupon.couponPreviewImageDataUrl || null
  );
  const [expiresAt, setExpiresAt] = useState(coupon.expiresAt);
  const [store, setStore] = useState(normalizeStoreKey(coupon.store));
  const [memo, setMemo] = useState(coupon.memo || "");
  const [barcode, setBarcode] = useState(coupon.barcode || "");
  const [codeType, setCodeType] = useState(normalizeCodeType(coupon.codeType));
  const [scanning, setScanning] = useState(false);
  const [barcodeCropping, setBarcodeCropping] = useState(false);
  const [scanMessage, setScanMessage] = useState("");
  const [lensBusy, setLensBusy] = useState(false);
  const [lensMessage, setLensMessage] = useState("");
  const [lensRegistrationOpen, setLensRegistrationOpen] = useState(false);
  const [lensProductName, setLensProductName] = useState("");
  const touchStartRef = useRef({ x: 0, y: 0 });
  const barcodeCropPromiseRef = useRef(null);
  const latestCouponRef = useRef(coupon);
  latestCouponRef.current = coupon;

  const status = computeStatus(coupon);
  const barcodeDetectedStore = codeType === "qr" ? "" : detectStoreFromBarcode(barcode);
  const barcodeDup = findDuplicateCoupon(coupons, barcode, coupon.id, codeType);

  function handleImageFile(e) {
    const file = e.target.files?.[0];
    if (!file || !file.type?.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result;
      setImageDataUrl(dataUrl);
      setBarcodeImageDataUrl(null);
      setCouponPreviewImageDataUrl(null);
      setCodeType("");
      // 画像を選んだ時点で読み取りを始め、手動でボタンを押す手間をなくす。
      // state の反映を待たず、選択した元画像をそのまま解析に渡す。
      autoScan(dataUrl);
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  }

  function handleTouchStart(e) {
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  }

  function handleTouchEnd(e) {
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx < 0 && onNext) onNext();
      else if (dx > 0 && onPrev) onPrev();
    }
  }

  async function autoScan(targetImage = imageDataUrl) {
    if (!targetImage || scanning) return;
    setScanning(true);
    let detectedStore = "";
    let detectedDate = "";
    let detectedName = "";
    let suggestedName = "";
    try {
      setScanMessage("バーコードを解析中…");
      const barcodeResult = await scanBarcodeWithCrop(targetImage);
      let barcodeText = barcodeResult.text;
      let detectedCodeType = normalizeCodeType(barcodeResult.codeType);
      if (detectedCodeType) setCodeType(detectedCodeType);
      if (!productImageDataUrl && barcodeResult.barcodeImageDataUrl) {
        setBarcodeImageDataUrl(barcodeResult.barcodeImageDataUrl);
      }
      if (!productImageDataUrl && barcodeResult.couponPreviewImageDataUrl) {
        setCouponPreviewImageDataUrl(barcodeResult.couponPreviewImageDataUrl);
      }

      setScanMessage("文字を認識中…（初回は時間がかかります）");
      const { text, productName: scannedName, productNameConfidence, detectedTextStore } = await scanText(targetImage, (pct) =>
        setScanMessage(`文字を認識中…${pct}%`)
      );
      detectedDate = extractExpiryDate(text);
      if (detectedDate) setExpiresAt(detectedDate);
      detectedName = productNameConfidence === "high" ? scannedName : "";
      suggestedName = productNameConfidence === "low" ? scannedName : "";
      if (detectedName && !productName) {
        setProductName(detectedName);
        setProductNameCandidate("");
      } else if (suggestedName) {
        setProductNameCandidate(suggestedName);
      }

      // ファミマの28桁のような密なバーコードは画像からだと解像度不足で読み取れないことがあるため、
      // 失敗した場合は印字されている数字をOCRで拾って代わりに使う
      let barcodeSource = "image";
      if (!barcodeText && detectedCodeType !== "qr") {
        const guess = extractBarcodeNumberGuess(text);
        if (guess) {
          barcodeText = guess;
          detectedCodeType = "barcode";
          setCodeType("barcode");
          barcodeSource = "ocr";
        }
      }

      detectedStore = detectedCodeType === "qr" ? "" : detectStoreFromBarcode(barcodeText) || detectedTextStore;
      if (detectedStore) setStore(detectedStore);
      if (detectedCodeType === "qr") {
        setBarcode(resolveQrCode(barcodeText, coupon.barcode, coupon.codeType));
      } else if (barcodeText) {
        setBarcode(normalizeScannedCode(barcodeText, detectedCodeType));
      }

      const dup = barcodeText
        ? findDuplicateCoupon(coupons, barcodeText, coupon.id, detectedCodeType)
        : null;

      const found = [
        detectedStore && `店舗:${storeLabel(detectedStore)}`,
        detectedDate && `期限:${detectedDate}`,
        detectedName && `商品名:${detectedName}`,
        suggestedName && `商品名候補(未確認):${suggestedName}`,
        barcodeText && detectedCodeType === "qr" && "QRコード",
        barcodeText && barcodeSource === "ocr" && "バーコード番号(数字OCR)",
      ].filter(Boolean);
      const dupWarning = dup
        ? `⚠️「${displayName(dup)}」と同じ${detectedCodeType === "qr" ? "QRコード" : "バーコード"}です（重複の可能性）。`
        : "";
      setScanMessage(
        (found.length
          ? `${found.join(" / ")} を入力しました。内容を確認してください。`
          : "読み取れませんでした。手入力してください。") + (dupWarning ? ` ${dupWarning}` : "")
      );
    } catch (e) {
      console.error("[autoScan] 読み取りに失敗しました", e);
      const msg = String((e && e.message) || e || "");
      if (/module|chunk|fetch|network/i.test(msg)) {
        setScanMessage(
          "アプリの更新が必要かもしれません。画面を下に引っ張るなどして再読み込みしてから、もう一度お試しください。"
        );
      } else {
        setScanMessage(
          `読み取りに失敗しました${msg ? `（${msg.slice(0, 50)}）` : ""}。もう一度試すか、手入力してください。`
        );
      }
    } finally {
      setScanning(false);
    }
  }

  // 未整理クーポンを開いて登録するタイミングで、画像があれば自動で読み取る
  // （とりあえず貼るだけバーで追加した時点で背景処理済み＝autoScanned の場合は二重に読み取らない。
  //   そのときはクラウド保存用に圧縮済みの画像しか残っておらず、バーコードの細い線が潰れて
  //   読み取れなくなっていることが多いため、再スキャンしても無駄になりやすい）
  useEffect(() => {
    if (
      coupon.inbox &&
      coupon.imageDataUrl &&
      !coupon.autoScanned &&
      coupon.source !== "line"
    ) {
      autoScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 通常の画像クーポンに切り出し済みバーコードまたは商品プレビューがない場合は、
  // 詳細を開いたタイミングで軽量な画像検出だけを行う。URL取り込みはimageDataUrl自体が
  // 公式バーコード画像なので、productImageDataUrlがある券では再切り出ししない。
  useEffect(() => {
    if (
      !coupon.imageDataUrl ||
      coupon.productImageDataUrl ||
      (coupon.barcodeImageDataUrl && coupon.couponPreviewImageDataUrl && coupon.codeType) ||
      (coupon.inbox && !coupon.autoScanned)
    ) {
      return undefined;
    }

    let cancelled = false;
    setBarcodeCropping(true);
    // React StrictModeは開発時にEffectを再実行するため、同じ解析Promiseを共有して
    // 1回の詳細表示で画像解析が二重に走らないようにする。
    if (!barcodeCropPromiseRef.current) {
      barcodeCropPromiseRef.current = scanBarcodeWithCrop(coupon.imageDataUrl);
    }
    barcodeCropPromiseRef.current
      .then((result) => {
        const croppedBarcode = result?.barcodeImageDataUrl;
        const croppedPreview = result?.couponPreviewImageDataUrl;
        const detectedCodeType = normalizeCodeType(result?.codeType);
        const detectedCodeText = result?.text;
        if (cancelled || (!croppedBarcode && !croppedPreview && !detectedCodeType)) return;
        const latestCoupon = latestCouponRef.current;
        const updates = {};
        // 旧版で横長として保存されたQR画像は、正方形の切り出し結果で置き換える。
        if (detectedCodeType === "qr" && croppedBarcode) {
          setBarcodeImageDataUrl(croppedBarcode);
          updates.barcodeImageDataUrl = croppedBarcode;
        } else if (latestCoupon.barcodeImageDataUrl) {
          setBarcodeImageDataUrl(latestCoupon.barcodeImageDataUrl);
        } else if (croppedBarcode) {
          setBarcodeImageDataUrl(croppedBarcode);
          updates.barcodeImageDataUrl = croppedBarcode;
        }
        if (latestCoupon.couponPreviewImageDataUrl) {
          setCouponPreviewImageDataUrl(latestCoupon.couponPreviewImageDataUrl);
        } else if (croppedPreview) {
          setCouponPreviewImageDataUrl(croppedPreview);
          updates.couponPreviewImageDataUrl = croppedPreview;
        }
        if (detectedCodeType && detectedCodeType !== latestCoupon.codeType) {
          setCodeType(detectedCodeType);
          updates.codeType = detectedCodeType;
        }
        // 旧版はQR内のURL等も数字だけへ変換していたため、QRと確定した時点で
        // ZXingが読んだ内容へ戻す。店舗・商品名・期限は変更しない。
        if (
          detectedCodeType === "qr" &&
          resolveQrCode(detectedCodeText, latestCoupon.barcode, latestCoupon.codeType) !==
            latestCoupon.barcode
        ) {
          const nextCode = resolveQrCode(
            detectedCodeText,
            latestCoupon.barcode,
            latestCoupon.codeType
          );
          setBarcode(nextCode);
          updates.barcode = nextCode;
        }
        if (!Object.keys(updates).length) {
          return;
        }
        onUpdate({
          ...latestCoupon,
          ...updates,
          updatedAt: new Date().toISOString(),
        });
      })
      .catch((error) => {
        console.error("[autoCropBarcode] バーコード部分の切り出しに失敗しました", error);
      })
      .finally(() => {
        if (!cancelled) setBarcodeCropping(false);
      });

    return () => {
      cancelled = true;
    };
    // クーポンを切り替えるとDetailModal自体がkeyで再生成されるため、初回だけ実行する。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveEdit() {
    const dup = findDuplicateCoupon(coupons, barcode, coupon.id, codeType);
    if (dup) {
      const ok = window.confirm(
        `このクーポンは「${displayName(dup)}」と同じ${codeType === "qr" ? "QRコード" : "バーコード"}のようです。重複登録の可能性がありますが、このまま登録しますか？`
      );
      if (!ok) return;
    }
    // 画像が新しく選ばれた／変わった場合のみ圧縮する（既存のクラウド画像はそのまま）
    let finalImage = imageDataUrl;
    if (finalImage && finalImage !== coupon.imageDataUrl) {
      try {
        finalImage = await compressImageForStorage(finalImage);
      } catch (e) {
        console.error("[saveEdit] 画像の圧縮に失敗しました", e);
      }
    }
    onUpdate({
      ...coupon,
      productName,
      productNameCandidate: productName.trim() ? "" : productNameCandidate,
      url,
      imageDataUrl: finalImage,
      productImageDataUrl,
      barcodeImageDataUrl,
      couponPreviewImageDataUrl,
      sourceType: finalImage ? "screenshot" : url ? "url" : coupon.sourceType,
      expiresAt,
      store,
      memo,
      barcode: normalizeScannedCode(barcode, codeType),
      codeType: normalizeCodeType(codeType) || null,
      inbox: false,
      updatedAt: new Date().toISOString(),
    });
    onClose();
  }

  function markUsed() {
    const updated = {
      ...coupon,
      status: "used",
      inbox: false,
      usedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (onMarkUsed) onMarkUsed(updated);
    else onUpdate(updated);
  }

  // クーポンを開いたまま、その1件を読み取り直す。
  // 一覧の「読み取り直す」と同じ方針で、商品名と期限は再読結果で上書きする。
  // 店舗・バーコードは手で直している可能性があるので空のときだけ埋める。
  async function rescanAndOverwrite() {
    if (!coupon.imageDataUrl) return;
    setScanning(true);
    setScanMessage("バーコードを解析中…");
    try {
      const barcodeResult = await scanBarcodeWithCrop(coupon.imageDataUrl);
      let barcodeText = barcodeResult.text;
      let detectedCodeType = normalizeCodeType(barcodeResult.codeType);
      const detectedBarcodeImage =
        !coupon.productImageDataUrl && barcodeResult.barcodeImageDataUrl
          ? barcodeResult.barcodeImageDataUrl
          : null;
      const detectedCouponPreviewImage =
        !coupon.productImageDataUrl && barcodeResult.couponPreviewImageDataUrl
          ? barcodeResult.couponPreviewImageDataUrl
          : null;
      if (detectedBarcodeImage) {
        setBarcodeImageDataUrl(detectedBarcodeImage);
      }
      if (detectedCodeType) setCodeType(detectedCodeType);
      if (detectedCouponPreviewImage) {
        setCouponPreviewImageDataUrl(detectedCouponPreviewImage);
      }
      if (detectedBarcodeImage || detectedCouponPreviewImage) {
        // OCRは端末によって1分以上かかるため、切り出せたバーコード画像だけは
        // 待たずに先に保存して、途中で画面を閉じても結果が残るようにする。
        onUpdate({
          ...coupon,
          barcodeImageDataUrl: detectedBarcodeImage || coupon.barcodeImageDataUrl || null,
          couponPreviewImageDataUrl:
            detectedCouponPreviewImage || coupon.couponPreviewImageDataUrl || null,
          codeType: detectedCodeType || normalizeCodeType(coupon.codeType) || null,
          updatedAt: new Date().toISOString(),
        });
      }
      setScanMessage("文字を認識中…（初回は時間がかかります）");
      const { text, productName: scannedName, productNameConfidence, detectedTextStore } = await scanText(coupon.imageDataUrl, (pct) =>
        setScanMessage(`文字を認識中…${pct}%`)
      );
      if (!barcodeText && detectedCodeType !== "qr") {
        barcodeText = extractBarcodeNumberGuess(text);
        if (barcodeText) detectedCodeType = "barcode";
      }
      const detectedStore = detectedCodeType === "qr" ? "" : detectStoreFromBarcode(barcodeText) || detectedTextStore;
      const detectedDate = extractExpiryDate(text);
      const detectedName = productNameConfidence === "high" ? scannedName : "";
      const suggestedName = productNameConfidence === "low" ? scannedName : "";

      const next = {
        ...coupon,
        productName: detectedName || coupon.productName || "",
        productNameCandidate: detectedName ? "" : suggestedName || coupon.productNameCandidate || "",
        store: normalizeStoreKey(coupon.store) || detectedStore || "",
        expiresAt: detectedDate || coupon.expiresAt || "",
        barcode:
          (detectedCodeType === "qr"
            ? resolveQrCode(barcodeText, coupon.barcode, coupon.codeType)
            : coupon.barcode || normalizeScannedCode(barcodeText, detectedCodeType)) || "",
        codeType: detectedCodeType || normalizeCodeType(coupon.codeType) || null,
        barcodeImageDataUrl:
          detectedBarcodeImage ||
          coupon.barcodeImageDataUrl ||
          null,
        couponPreviewImageDataUrl:
          detectedCouponPreviewImage ||
          coupon.couponPreviewImageDataUrl ||
          null,
        updatedAt: new Date().toISOString(),
      };
      onUpdate(next);
      // 編集画面に切り替えたときに古い値が出ないよう、入力欄の状態も揃えておく
      setProductName(next.productName);
      setProductNameCandidate(next.productNameCandidate);
      setStore(next.store);
      setExpiresAt(next.expiresAt);
      setBarcode(next.barcode);
      setCodeType(normalizeCodeType(next.codeType));
      setBarcodeImageDataUrl(next.barcodeImageDataUrl);
      setCouponPreviewImageDataUrl(next.couponPreviewImageDataUrl);
      const updatedFields = [
        detectedName && `商品名を「${detectedName}」`,
        detectedDate && `期限を「${detectedDate}」`,
      ].filter(Boolean);
      setScanMessage(
        (updatedFields.length ? `${updatedFields.join("、")}に更新しました。` : "") +
        (!detectedName
          ? suggestedName
            ? `確定できない候補「${suggestedName}」を表示し、現在の商品名を保持しました。`
            : "商品名は確実に読み取れなかったため、現在の商品名を保持しました。"
          : "")
      );
    } catch (e) {
      console.error("[rescanAndOverwrite] 読み取りに失敗しました", e);
      setScanMessage("読み取りに失敗しました。もう一度お試しください。");
    } finally {
      setScanning(false);
    }
  }

  async function searchProductWithGoogleLens() {
    const lensImage = selectLensImage(coupon);
    if (!lensImage.dataUrl || lensBusy) return;
    if (!lensImage.productOnly) {
      const confirmed = window.confirm(
        "このクーポンには分離した商品画像がないため、券面全体をGoogle Lensへ送ります。バーコードなどが含まれる場合があります。続けますか？"
      );
      if (!confirmed) return;
    }

    setLensBusy(true);
    setLensMessage("");
    try {
      const result = await handoffImageToGoogleLens(lensImage.dataUrl);
      setLensRegistrationOpen(true);
      if (result.method === "share") {
        setLensMessage("共有先でGoogleまたはGoogle Lensを選び、商品名を確認してください。戻ったら下へ入力できます。");
      } else if (result.method === "clipboard") {
        setLensMessage("商品画像をコピーしてGoogle画像検索を開きました。画像を貼り付けて検索し、戻ったら下へ商品名を入力してください。");
      } else {
        setLensMessage("Google画像検索を開きました。商品画像をアップロードし、戻ったら下へ商品名を入力してください。");
      }
    } catch (error) {
      if (error?.name === "AbortError") {
        setLensMessage("Google Lensへの共有をキャンセルしました。");
      } else {
        console.error("[searchProductWithGoogleLens] 商品画像を渡せませんでした", error);
        setLensMessage("商品画像をGoogle Lensへ渡せませんでした。もう一度お試しください。");
      }
    } finally {
      setLensBusy(false);
    }
  }

  function registerLensProductName() {
    const nextName = lensProductName.trim();
    if (!nextName) return;
    const next = {
      ...coupon,
      productName: nextName,
      productNameCandidate: "",
      updatedAt: new Date().toISOString(),
    };
    onUpdate(next);
    setProductName(nextName);
    setProductNameCandidate("");
    setLensProductName("");
    setLensRegistrationOpen(false);
    setLensMessage(`商品名を「${nextName}」に更新しました。`);
  }

  function markUnused() {
    onUpdate({ ...coupon, status: "unused", usedAt: null, updatedAt: new Date().toISOString() });
  }

  // URL取り込みでは imageDataUrl 自体が公式コード画像、通常の画像取り込みでは
  // barcodeImageDataUrl が切り出したバーコード／QRコード画像になる。表示時は同じ扱いにして、
  // 必ず商品画像・元の券面より先に置く。
  const codeLabel = codeType === "qr" ? "QRコード" : "バーコード";
  const displayedBarcodeImageDataUrl =
    barcodeImageDataUrl || (productImageDataUrl ? imageDataUrl : null);
  const displayedCouponImageDataUrl = productImageDataUrl
    ? null
    : couponPreviewImageDataUrl || imageDataUrl;
  const showingCroppedCouponPreview = Boolean(
    !productImageDataUrl && couponPreviewImageDataUrl
  );
  const firstViewImageLabel = displayedBarcodeImageDataUrl
    ? codeLabel
    : coupon.productImageDataUrl
      ? "商品画像"
      : displayedCouponImageDataUrl
        ? showingCroppedCouponPreview
          ? "商品部分（自動切り出し）"
          : "クーポン画像"
        : null;

  const editableCouponImageSection = (
    <>
      <div style={fieldLabel}>
        {productImageDataUrl ? `${codeLabel}画像（任意）` : "クーポン画像（任意）"}
      </div>
      {imageDataUrl ? (
        <div style={{ marginBottom: 14 }}>
          <img
            src={imageDataUrl}
            alt={productImageDataUrl ? `${codeLabel}画像` : "クーポン画像"}
            style={{
              width: "100%",
              maxHeight: 180,
              objectFit: "contain",
              borderRadius: 12,
              border: `1px solid ${COLORS.line}`,
              display: "block",
              background: "#FFF9F6",
            }}
          />
          <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
            <div style={{ position: "relative", flex: 1 }}>
              <input
                type="file"
                accept="image/*"
                onChange={handleImageFile}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  opacity: 0,
                  cursor: "pointer",
                }}
              />
              <span
                style={{
                  ...imageActionBtnStyle,
                  display: "block",
                  textAlign: "center",
                  boxSizing: "border-box",
                }}
              >
                画像を変更
              </span>
            </div>
            <button
              onClick={() => {
                setImageDataUrl(null);
                setBarcodeImageDataUrl(null);
                setCouponPreviewImageDataUrl(null);
              }}
              style={{
                ...imageActionBtnStyle,
                flex: 1,
                color: "#B8433A",
                borderColor: "rgba(184,67,58,0.35)",
              }}
            >
              画像を削除
            </button>
          </div>
        </div>
      ) : (
        <div
          style={{
            position: "relative",
            width: "100%",
            padding: "22px 14px",
            borderRadius: 10,
            border: `1.5px dashed ${COLORS.line}`,
            background: "#FFF9F6",
            color: COLORS.muted,
            fontFamily: "'M PLUS Rounded 1c', sans-serif",
            fontSize: 13,
            textAlign: "center",
            boxSizing: "border-box",
            marginBottom: 10,
          }}
        >
          <input
            type="file"
            accept="image/*"
            onChange={handleImageFile}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              opacity: 0,
              cursor: "pointer",
            }}
          />
          <ImageIcon size={20} color={COLORS.line} style={{ marginBottom: 6 }} />
          <div>タップして画像を追加</div>
        </div>
      )}
    </>
  );
  const editAndCloseButtons = (
    <>
      <button
        onClick={() => setEditing((value) => !value)}
        aria-label={editing ? "編集画面を閉じる" : "編集する"}
        style={{ ...iconBtnStyle, width: 44, height: 44, flexShrink: 0 }}
      >
        {editing ? <Check size={20} color={COLORS.forest} /> : <Pencil size={19} color={COLORS.ink} />}
      </button>
      <button
        onClick={onClose}
        aria-label="閉じる"
        style={{ ...iconBtnStyle, width: 44, height: 44, flexShrink: 0 }}
      >
        <X size={22} color={COLORS.ink} />
      </button>
    </>
  );
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(91,74,72,0.45)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        boxSizing: "border-box",
        paddingTop: "calc(8px + env(safe-area-inset-top))",
        paddingBottom: "calc(8px + env(safe-area-inset-bottom))",
        zIndex: 50,
      }}
      onClick={onClose}
    >
      <div
        className={`sheet${pageTransition ? ` coupon-page-${pageTransition}` : ""}`}
        data-page-transition={pageTransition || "idle"}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        style={{
          background: COLORS.paper,
          width: "100%",
          maxWidth: 480,
          borderRadius: 20,
          // 高さ(max-height)と下の余白は .sheet 側で指定する。
          // ここで padding や maxHeight を書くとインラインが勝ってしまうため書かない。
          paddingTop: 12,
          paddingLeft: 20,
          paddingRight: 20,
          overflowY: "auto",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexShrink: 0 }}>
            <StampBadge status={status} />
            <CouponPositionBadge position={position} />
          </div>
          {!editing && firstViewImageLabel && (
            <span data-detail-top-image-label style={detailImageLabelStyle}>
              {firstViewImageLabel}
            </span>
          )}
        </div>

        {editing ? (
          <>
            {barcodeImageDataUrl && (
              <div style={{ marginBottom: 14 }}>
                <div style={fieldLabel}>切り出した{codeLabel}</div>
                <img
                  src={barcodeImageDataUrl}
                  alt={`切り出した${codeLabel}`}
                  style={{
                    width: "100%",
                    maxHeight: 150,
                    objectFit: "contain",
                    borderRadius: 12,
                    border: `1px solid ${COLORS.line}`,
                    display: "block",
                    background: "#fff",
                  }}
                />
              </div>
            )}
            {productImageDataUrl && editableCouponImageSection}
            {productImageDataUrl && (
              <div style={{ marginBottom: 14 }}>
                <div style={fieldLabel}>商品画像</div>
                <img
                  src={productImageDataUrl}
                  alt={coupon.productName || "商品画像"}
                  style={{
                    width: "100%",
                    maxHeight: 180,
                    objectFit: "contain",
                    borderRadius: 12,
                    border: `1px solid ${COLORS.line}`,
                    display: "block",
                    background: "#FFF9F6",
                  }}
                />
              </div>
            )}
            {!productImageDataUrl && editableCouponImageSection}
            <div
              data-detail-action-row
              style={{
                display: "flex",
                justifyContent: imageDataUrl ? "flex-start" : "flex-end",
                alignItems: "center",
                gap: 8,
                marginBottom: scanMessage && imageDataUrl ? 6 : 14,
              }}
            >
              {imageDataUrl && (
                <button
                  onClick={() => autoScan()}
                  disabled={scanning}
                  aria-label="画像から自動読み取り"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    flex: 1,
                    minWidth: 0,
                    padding: "10px 12px",
                    borderRadius: 10,
                    border: `1.5px solid ${COLORS.forest}`,
                    background: scanning ? COLORS.line : COLORS.forestSoft,
                    color: COLORS.forest,
                    fontFamily: "'M PLUS Rounded 1c', sans-serif",
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: scanning ? "not-allowed" : "pointer",
                  }}
                >
                  <ScanLine size={15} />
                  {scanning ? "読み取り中…" : "画像から自動読み取り"}
                </button>
              )}
              {editAndCloseButtons}
            </div>
            {scanMessage && imageDataUrl && (
              <div
                style={{
                  marginBottom: 14,
                  fontFamily: "'M PLUS Rounded 1c', sans-serif",
                  fontSize: 12,
                  color: COLORS.muted,
                }}
              >
                {scanMessage}
              </div>
            )}
            <label style={fieldLabel}>
              {codeType === "qr" ? "QRコード内容（任意）" : "バーコード番号（任意）"}
              <input
                value={barcode}
                onChange={(e) => {
                  const v = e.target.value;
                  setBarcode(v);
                  const detected = detectStoreFromBarcode(v);
                  if (detected && !store) setStore(detected);
                }}
                inputMode={codeType === "qr" ? "text" : "numeric"}
                placeholder={codeType === "qr" ? "読み取ると自動入力されます" : "スキャンすると自動入力されます"}
                style={{ ...inputStyle, fontFamily: "monospace", letterSpacing: 1 }}
              />
              {barcode && codeType !== "qr" && (
                <div
                  style={{
                    marginTop: 4,
                    fontFamily: "'M PLUS Rounded 1c', sans-serif",
                    fontSize: 12,
                    color: COLORS.muted,
                  }}
                >
                  {barcodeDetectedStore
                    ? `店舗判定: ${storeLabel(barcodeDetectedStore)}`
                    : "店舗を自動判定できませんでした（下で手動選択してください）"}
                </div>
              )}
              {barcodeDup && (
                <div
                  style={{
                    marginTop: 4,
                    fontFamily: "'M PLUS Rounded 1c', sans-serif",
                    fontSize: 12,
                    fontWeight: 700,
                    color: "#B8433A",
                  }}
                >
                  ⚠️「{displayName(barcodeDup)}」と同じ{codeType === "qr" ? "QRコード" : "バーコード"}です（重複登録の可能性）
                </div>
              )}
            </label>
            <label style={fieldLabel}>
              クーポンURL（任意）
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://..."
                style={{ ...inputStyle, wordBreak: "break-all" }}
              />
            </label>
            {url.trim() && (
              <a
                href={url.trim()}
                target="_blank"
                rel="noreferrer"
                style={{
                  ...primaryBtn(COLORS.ink),
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  textDecoration: "none",
                  marginTop: -4,
                  marginBottom: 14,
                }}
              >
                <ScanLine size={15} />
                {url.trim().startsWith("https://valuegift.jp/") ? "券面を開いて利用する" : "URLを開いてスキャン"}
                <ExternalLink size={13} />
              </a>
            )}
            {productNameCandidate && (
              <div
                role="status"
                style={{
                  marginBottom: 12,
                  padding: 10,
                  borderRadius: 10,
                  border: `1px solid ${COLORS.amber}`,
                  background: COLORS.amberSoft,
                  color: COLORS.ink,
                  fontFamily: "'M PLUS Rounded 1c', sans-serif",
                  fontSize: 12,
                  lineHeight: 1.6,
                }}
              >
                <div>読み取り候補（未確認）: <strong>{productNameCandidate}</strong></div>
                <button
                  type="button"
                  onClick={() => setProductName(productNameCandidate)}
                  style={{ ...secondaryBtn, marginTop: 7, padding: "6px 10px", fontSize: 12 }}
                >
                  候補を商品名欄に入れる
                </button>
              </div>
            )}
            <label style={fieldLabel}>
              商品名
              <input value={productName} onChange={(e) => setProductName(e.target.value)} style={inputStyle} />
            </label>
            <div style={fieldLabel}>
              使える店舗
              <StoreChips value={store} onChange={setStore} />
            </div>
            <label style={fieldLabel}>
              有効期限
              <input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} style={inputStyle} />
            </label>
            <label style={fieldLabel}>
              メモ
              <textarea
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                rows={3}
                style={{ ...inputStyle, resize: "vertical", fontFamily: "'M PLUS Rounded 1c', sans-serif" }}
              />
            </label>
            <button onClick={saveEdit} style={primaryBtn(COLORS.forest)}>
              {coupon.inbox ? "この内容で登録する" : "変更を保存"}
            </button>
            <button
              onClick={() => {
                if (window.confirm("このクーポンを削除しますか？")) onDelete(coupon.id);
              }}
              style={{
                width: "100%",
                marginTop: 10,
                padding: "11px 12px",
                borderRadius: 10,
                border: `1px solid ${COLORS.line}`,
                background: "transparent",
                color: COLORS.muted,
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              削除する
            </button>
          </>
        ) : (
          <>
            {barcodeCropping && (!displayedBarcodeImageDataUrl || !couponPreviewImageDataUrl) && (
              <div
                role="status"
                style={{
                  marginBottom: 8,
                  padding: "9px 10px",
                  borderRadius: 10,
                  background: COLORS.forestSoft,
                  color: COLORS.forest,
                  fontFamily: "'M PLUS Rounded 1c', sans-serif",
                  fontSize: 12,
                  fontWeight: 700,
                  textAlign: "center",
                }}
              >
                画像を見やすく整えています…
              </div>
            )}
            {displayedBarcodeImageDataUrl && (
              <div data-detail-image={codeType === "qr" ? "qr" : "barcode"} style={{ marginBottom: 8 }}>
                <img
                  src={displayedBarcodeImageDataUrl}
                  alt={codeLabel}
                  style={{
                    width: "100%",
                    maxHeight: codeType === "qr" ? "min(24dvh, 190px)" : "min(18dvh, 140px)",
                    objectFit: "contain",
                    borderRadius: 12,
                    border: `1px solid ${COLORS.line}`,
                    display: "block",
                    background: "#fff",
                  }}
                />
              </div>
            )}
            {coupon.productImageDataUrl && (
              <div
                data-detail-image="product"
                style={{ position: "relative", marginBottom: 10 }}
              >
                {displayedBarcodeImageDataUrl && (
                  <span data-detail-image-overlay-label style={detailImageOverlayLabelStyle}>
                    商品画像
                  </span>
                )}
                <img
                  src={coupon.productImageDataUrl}
                  alt={coupon.productName || "商品画像"}
                  style={{
                    width: "100%",
                    maxHeight: "min(38dvh, 310px)",
                    objectFit: "contain",
                    borderRadius: 12,
                    border: `1px solid ${COLORS.line}`,
                    display: "block",
                    background: "#FFF9F6",
                  }}
                />
              </div>
            )}
            {displayedCouponImageDataUrl && (
              <div
                data-detail-image="coupon"
                style={{ position: "relative", marginBottom: 10 }}
              >
                {displayedBarcodeImageDataUrl && (
                  <span data-detail-image-overlay-label style={detailImageOverlayLabelStyle}>
                    {showingCroppedCouponPreview ? "商品部分（自動切り出し）" : "クーポン画像"}
                  </span>
                )}
                <img
                  src={displayedCouponImageDataUrl}
                  alt={coupon.productName}
                  style={{
                    width: "100%",
                    maxHeight: "min(38dvh, 310px)",
                    objectFit: "contain",
                    borderRadius: 12,
                    border: `1px solid ${COLORS.line}`,
                    display: "block",
                    background: "#FFF9F6",
                  }}
                />
              </div>
            )}

            {coupon.url && (
              <a
                href={coupon.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  ...primaryBtn(COLORS.ink),
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  textDecoration: "none",
                  marginBottom: 12,
                }}
              >
                <ExternalLink size={15} />
                {isValueGiftCoupon ? "券面を開いて利用する" : "URLを開いてスキャン"}
              </a>
            )}

            <div
              data-detail-action-row
              style={{
                display: "flex",
                justifyContent: "flex-start",
                alignItems: "center",
                gap: 8,
                marginBottom: 12,
              }}
            >
              {status !== "used" ? (
                <button
                  onClick={markUsed}
                  aria-label="使用済みにする"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flex: 1,
                    minWidth: 0,
                    padding: "11px 12px",
                    borderRadius: 10,
                    border: "none",
                    background: COLORS.crimson,
                    color: COLORS.paper,
                    fontFamily: "'M PLUS Rounded 1c', sans-serif",
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: "pointer",
                  }}
                >
                  使用済みにする
                </button>
              ) : (
                <button
                  onClick={markUnused}
                  aria-label="未使用に戻す"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flex: 1,
                    minWidth: 0,
                    padding: "11px 12px",
                    borderRadius: 10,
                    border: "none",
                    background: COLORS.forest,
                    color: COLORS.paper,
                    fontFamily: "'M PLUS Rounded 1c', sans-serif",
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: "pointer",
                  }}
                >
                  未使用に戻す
                </button>
              )}
              {editAndCloseButtons}
            </div>

            <h2
              style={{
                fontFamily: "'Zen Maru Gothic', sans-serif",
                fontWeight: 800,
                fontSize: 22,
                color: COLORS.ink,
                margin: "4px 0 6px",
              }}
            >
              {displayName(coupon)}
            </h2>
            <div
              style={{
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontSize: 13,
                color: COLORS.muted,
                display: "flex",
                alignItems: "center",
                gap: 6,
                marginBottom: 16,
                flexWrap: "wrap",
              }}
            >
              <Clock size={13} />
              期限 {fmtDate(coupon.expiresAt)}
              <StoreBadge store={coupon.store} small />
              {status === "used" && <span>使用日 {coupon.usedAt ? fmtDate(coupon.usedAt) : "未記録"}</span>}
            </div>

            {(coupon.productImageDataUrl || coupon.imageDataUrl) && (
              <div
                style={{
                  marginBottom: 16,
                  padding: 12,
                  borderRadius: 12,
                  border: `1px solid ${COLORS.line}`,
                  background: "#FFF9F6",
                }}
              >
                {coupon.imageDataUrl && (
                  <div style={{ marginBottom: 10 }}>
                    <button
                      onClick={rescanAndOverwrite}
                      disabled={scanning}
                      aria-label="読み取り直す"
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 6,
                        padding: "13px 12px",
                        borderRadius: 10,
                        border: `1.5px solid ${COLORS.forest}`,
                        background: scanning ? COLORS.line : COLORS.forestSoft,
                        color: COLORS.forest,
                        fontFamily: "'M PLUS Rounded 1c', sans-serif",
                        fontWeight: 700,
                        fontSize: 14,
                        cursor: scanning ? "not-allowed" : "pointer",
                      }}
                    >
                      <ScanLine size={15} />
                      {scanning ? "読み取り中…" : "読み取り直す"}
                    </button>
                    {scanMessage && (
                      <div
                        style={{
                          marginTop: 6,
                          fontFamily: "'M PLUS Rounded 1c', sans-serif",
                          fontSize: 12,
                          color: COLORS.muted,
                        }}
                      >
                        {scanMessage}
                      </div>
                    )}
                  </div>
                )}
                <button
                  onClick={searchProductWithGoogleLens}
                  disabled={lensBusy}
                  style={{
                    ...primaryBtn(COLORS.ink),
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 7,
                    opacity: lensBusy ? 0.6 : 1,
                    cursor: lensBusy ? "not-allowed" : "pointer",
                  }}
                >
                  <Search size={16} />
                  {lensBusy ? "商品画像を準備中…" : "Google Lensで商品名を調べる"}
                </button>
                <div
                  style={{
                    marginTop: 7,
                    fontFamily: "'M PLUS Rounded 1c', sans-serif",
                    fontSize: 11,
                    lineHeight: 1.55,
                    color: COLORS.muted,
                  }}
                >
                  {coupon.productImageDataUrl
                    ? "商品画像がGoogleへ送信されます。結果を確認してから登録します。"
                    : "分離画像がない券は、確認後に券面全体がGoogleへ送信されます。Lens上で商品部分を選んでください。"}
                </div>
                {lensMessage && (
                  <div
                    role="status"
                    style={{
                      marginTop: 8,
                      fontFamily: "'M PLUS Rounded 1c', sans-serif",
                      fontSize: 12,
                      lineHeight: 1.55,
                      color: COLORS.ink,
                    }}
                  >
                    {lensMessage}
                  </div>
                )}
                {lensRegistrationOpen && (
                  <div style={{ marginTop: 10 }}>
                    <input
                      value={lensProductName}
                      onChange={(event) => setLensProductName(event.target.value)}
                      placeholder="Lensで確認した商品名を入力・貼り付け"
                      aria-label="Lensで確認した商品名"
                      style={{ ...inputStyle, marginTop: 0 }}
                    />
                    <button
                      onClick={registerLensProductName}
                      disabled={!lensProductName.trim()}
                      style={{
                        ...primaryBtn(lensProductName.trim() ? COLORS.forest : COLORS.line),
                        marginTop: 8,
                        cursor: lensProductName.trim() ? "pointer" : "not-allowed",
                      }}
                    >
                      この商品名を登録
                    </button>
                  </div>
                )}
              </div>
            )}
            {coupon.barcode && (
              <div
                style={{
                  fontFamily: "monospace",
                  fontSize: 12,
                  letterSpacing: 1,
                  color: COLORS.muted,
                  marginTop: -10,
                  marginBottom: 16,
                }}
              >
                バーコード: {coupon.barcode}
              </div>
            )}

            {coupon.memo && (
              <div
                style={{
                  fontFamily: "'M PLUS Rounded 1c', sans-serif",
                  fontSize: 13,
                  color: COLORS.ink,
                  background: "#FFF9F6",
                  border: `1px solid ${COLORS.line}`,
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 16,
                  whiteSpace: "pre-wrap",
                }}
              >
                {coupon.memo}
              </div>
            )}

            {coupon.inbox && (
              <button
                onClick={() => setEditing(true)}
                style={{ ...primaryBtn(COLORS.amber), marginBottom: 10 }}
              >
                内容を登録する
              </button>
            )}

            <button
              onClick={() => {
                if (window.confirm("このクーポンを削除しますか？")) onDelete(coupon.id);
              }}
              style={{
                width: "100%",
                marginTop: 10,
                padding: "11px 12px",
                borderRadius: 10,
                border: `1px solid ${COLORS.line}`,
                background: "transparent",
                color: COLORS.muted,
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              削除する
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------
   共通スタイル
--------------------------------------------------------- */
const fieldLabel = {
  display: "block",
  fontFamily: "'M PLUS Rounded 1c', sans-serif",
  fontSize: 12,
  fontWeight: 700,
  color: COLORS.muted,
  marginBottom: 14,
};

const detailImageLabelStyle = {
  display: "inline-flex",
  alignItems: "center",
  minWidth: 0,
  maxWidth: "42%",
  boxSizing: "border-box",
  padding: "3px 7px",
  borderRadius: 999,
  border: `1px solid ${COLORS.line}`,
  background: "#FFF9F6",
  color: COLORS.muted,
  fontFamily: "'M PLUS Rounded 1c', sans-serif",
  fontSize: 10,
  fontWeight: 700,
  lineHeight: 1.2,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  flexShrink: 1,
};

const detailImageOverlayLabelStyle = {
  ...detailImageLabelStyle,
  position: "absolute",
  top: 7,
  right: 7,
  zIndex: 1,
  maxWidth: "calc(100% - 14px)",
  background: "rgba(255, 249, 246, 0.94)",
  boxShadow: "0 1px 4px rgba(91, 74, 72, 0.16)",
  pointerEvents: "none",
};

const inputStyle = {
  display: "block",
  width: "100%",
  marginTop: 6,
  padding: "10px 12px",
  borderRadius: 9,
  border: `1.5px solid ${COLORS.line}`,
  background: "#FFF9F6",
  color: COLORS.ink,
  fontFamily: "'M PLUS Rounded 1c', sans-serif",
  fontSize: 14,
  boxSizing: "border-box",
};

const iconBtnStyle = {
  width: 32,
  height: 32,
  borderRadius: "50%",
  border: `1px solid ${COLORS.line}`,
  background: "#FFF9F6",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "pointer",
};

const imageActionBtnStyle = {
  padding: "10px 12px",
  borderRadius: 8,
  border: `1px solid ${COLORS.line}`,
  background: "#FFF9F6",
  color: COLORS.ink,
  fontFamily: "'M PLUS Rounded 1c', sans-serif",
  fontSize: 12,
  fontWeight: 700,
  cursor: "pointer",
};

const secondaryBtn = {
  padding: "8px 10px",
  borderRadius: 8,
  border: `1px solid ${COLORS.line}`,
  background: "#FFF9F6",
  color: COLORS.ink,
  fontFamily: "'M PLUS Rounded 1c', sans-serif",
  fontWeight: 700,
  fontSize: 12,
  cursor: "pointer",
};

function primaryBtn(bg) {
  return {
    width: "100%",
    boxSizing: "border-box",
    padding: "13px 12px",
    borderRadius: 10,
    border: "none",
    background: bg,
    color: "#FFF9F6",
    fontFamily: "'M PLUS Rounded 1c', sans-serif",
    fontWeight: 700,
    fontSize: 14,
    cursor: "pointer",
  };
}

const MIGRATION_FLAG_KEY = "coupons:migratedToCloud";
const PRODUCT_GROUP_SORT_MIGRATION_KEY = "coupons:productGroupSortV1";

function initialSortKey() {
  const saved = localStorage.getItem("coupons:sortKey");
  // この機能の初回だけ新しい商品グループ順へ切り替える。以後はユーザーが
  // 期限順・追加順へ変えた選択をそのまま尊重する。
  if (!localStorage.getItem(PRODUCT_GROUP_SORT_MIGRATION_KEY)) {
    localStorage.setItem(PRODUCT_GROUP_SORT_MIGRATION_KEY, "1");
    localStorage.setItem("coupons:sortKey", "product");
    return "product";
  }
  return ["product", "expiry", "created", "createdAsc"].includes(saved)
    ? saved
    : "product";
}

// この端末のlocalStorageに残っている旧データを、初回だけ家族共有クラウドに移行する。
async function migrateLocalDataIfNeeded() {
  if (localStorage.getItem(MIGRATION_FLAG_KEY)) return;

  let localCoupons = [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) localCoupons = JSON.parse(raw);
  } catch (e) {
    // 壊れたデータは移行せず無視する
  }

  if (!Array.isArray(localCoupons) || !localCoupons.length) {
    localStorage.setItem(MIGRATION_FLAG_KEY, "1");
    return;
  }

  const ok = window.confirm(
    `この端末に保存されている${localCoupons.length}件のクーポンを、家族共有のクラウドに移行しますか？`
  );
  if (!ok) {
    localStorage.setItem(MIGRATION_FLAG_KEY, "1");
    return;
  }

  for (const raw of localCoupons) {
    const coupon = { store: "", inbox: false, barcode: "", ...raw };
    coupon.store = normalizeStoreKey(coupon.store);
    if (coupon.imageDataUrl) {
      try {
        coupon.imageDataUrl = await compressImageForStorage(coupon.imageDataUrl);
      } catch (e) {
        coupon.imageDataUrl = null;
      }
    }
    try {
      await saveCouponToCloud(coupon);
    } catch (e) {
      console.error("[migration] failed to save", coupon.id, e);
    }
  }
  localStorage.setItem(MIGRATION_FLAG_KEY, "1");
}

// 画面を左から右にスワイプする（戻る操作）と、ホーム画面に追加したアプリでは
// 確認なしでそのまま閉じてしまう。履歴にダミーの1件を積んでおき、
// 戻る操作をここで受け止めて終了確認を出す。
// このアプリは画面遷移を持たない1画面構成なので、戻る＝アプリを離れるとみなしてよい。
// （PWAかどうかで出し分けると、判定が効かない端末で素通りしてしまうため常に有効にする）
function useExitConfirm() {
  useEffect(() => {
    // 二重に積まないよう、目印つきの履歴が積まれていないときだけ積む
    if (!window.history.state || !window.history.state.__exitGuard) {
      window.history.pushState({ __exitGuard: true }, "");
    }
    function onPopState() {
      if (window.confirm("クーポン管理を終了しますか？")) {
        // ダミーを積み直さずにもう一段戻す＝アプリを離れる
        window.history.back();
      } else {
        // 残るならダミー履歴を積み直して、次の戻る操作にも備える
        window.history.pushState({ __exitGuard: true }, "");
      }
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
}

/* ---------------------------------------------------------
   メインアプリ
--------------------------------------------------------- */
export default function CouponApp() {
  useFonts();
  useSheetStyles();
  useExitConfirm();
  const [coupons, setCoupons] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState("unused");
  const [storeFilter, setStoreFilter] = useState("all");
  const [daysFilter, setDaysFilter] = useState("");
  // 並び順は端末ごとの好みなのでlocalStorageに保持する
  const [sortKey, setSortKey] = useState(initialSortKey);
  const [openCoupon, setOpenCoupon] = useState(null);
  const [detailPageTransition, setDetailPageTransition] = useState("");
  const detailPageTimersRef = useRef([]);
  const detailPageMovingRef = useRef(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [expiryBannerDismissed, setExpiryBannerDismissed] = useState(false);
  const [bulkScanProgress, setBulkScanProgress] = useState(null);
  const autoLineScanAttemptedRef = useRef(new Set());
  const [toasts, setToasts] = useState([]);
  const [syncError, setSyncError] = useState(false);

  function clearDetailPageTransition() {
    detailPageTimersRef.current.forEach((timer) => clearTimeout(timer));
    detailPageTimersRef.current = [];
    detailPageMovingRef.current = false;
    setDetailPageTransition("");
  }

  function openCouponDetail(coupon) {
    clearDetailPageTransition();
    setOpenCoupon(coupon);
  }

  function closeCouponDetail() {
    clearDetailPageTransition();
    setOpenCoupon(null);
  }

  function moveCouponDetail(nextCoupon, direction) {
    if (!nextCoupon || detailPageMovingRef.current) return;

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduceMotion) {
      setOpenCoupon(nextCoupon);
      setDetailPageTransition("");
      return;
    }

    detailPageMovingRef.current = true;
    setDetailPageTransition(`leave-${direction}`);
    const leaveTimer = setTimeout(() => {
      setOpenCoupon(nextCoupon);
      setDetailPageTransition(`enter-${direction}`);
      const enterTimer = setTimeout(() => {
        detailPageMovingRef.current = false;
        setDetailPageTransition("");
        detailPageTimersRef.current = [];
      }, 240);
      detailPageTimersRef.current = [enterTimer];
    }, 130);
    detailPageTimersRef.current = [leaveTimer];
  }

  useEffect(
    () => () => {
      detailPageTimersRef.current.forEach((timer) => clearTimeout(timer));
    },
    []
  );

  // 保存・削除の失敗を画面上部に数秒だけ表示する（alertの代わり）
  function notify(message) {
    const id = uid();
    setToasts((prev) => [...prev, { id, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }

  // 家族共有クラウド（Firestore）に接続し、以後はリアルタイムに同期する
  useEffect(() => {
    let unsubscribe = null;
    let cancelled = false;

    (async () => {
      try {
        await migrateLocalDataIfNeeded();
      } catch (e) {
        console.error("[migration] 移行に失敗しました", e);
      }
      try {
        unsubscribe = await subscribeCoupons(
          (list) => {
            if (cancelled) return;
            setCoupons(
              list.map((c) => ({
                inbox: false,
                barcode: "",
                ...c,
                store: normalizeStoreKey(c.store),
              }))
            );
            setLoaded(true);
            setSyncError(false);
          },
          (e) => {
            console.error("[coupons] 同期に失敗しました", e);
            setLoaded(true);
            if (!cancelled) setSyncError(true);
          }
        );
      } catch (e) {
        console.error("[coupons] 接続に失敗しました", e);
        setLoaded(true);
        if (!cancelled) setSyncError(true);
      }
    })();

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, []);

  // 期限切れ・使用済みになってからDELETE_AFTER_DAYS日経ったクーポンを自動で削除する
  // （HIDE_AFTER_DAYS日で一覧から消えるが、それまでは復元できるようクラウドに残す）
  useEffect(() => {
    if (!loaded) return;
    coupons.forEach((c) => {
      const status = computeStatus(c);
      if (status === "expired") {
        const d = daysUntil(c.expiresAt);
        if (d !== null && d <= -DELETE_AFTER_DAYS) {
          deleteCouponFromCloud(c.id).catch((e) => {
            console.error("[autoCleanup] 期限切れクーポンの削除に失敗しました", c.id, e);
          });
        }
      } else if (status === "used") {
        const d = daysSince(c.usedAt);
        if (d !== null && d >= DELETE_AFTER_DAYS) {
          deleteCouponFromCloud(c.id).catch((e) => {
            console.error("[autoCleanup] 使用済みクーポンの削除に失敗しました", c.id, e);
          });
        }
      }
    });
  }, [coupons, loaded]);

  function quickAdd({ sourceType, url = "", imageDataUrl = null }) {
    const now = new Date().toISOString();
    const coupon = {
      id: uid(),
      title: "",
      productName: "",
      productNameCandidate: "",
      sourceType,
      url,
      imageDataUrl,
      barcodeImageDataUrl: null,
      couponPreviewImageDataUrl: null,
      expiresAt: "",
      store: "",
      barcode: "",
      codeType: null,
      autoScanned: false,
      inbox: true,
      status: "unused",
      memo: "",
      createdAt: now,
      updatedAt: now,
      usedAt: null,
    };
    // すぐ画面に反映しつつ、裏側で画像を圧縮してからクラウドに保存する
    setCoupons((prev) => [coupon, ...prev]);
    setTab("inbox");

    (async () => {
      let toSave = coupon;
      if (imageDataUrl) {
        // Firestore保存用の圧縮（1MB制限対策）はバーコードの細い線を潰してしまい
        // 読み取れなくなるため、圧縮する前のオリジナル画像でバーコード・OCRを解析しておく
        try {
          const barcodeResult = await scanBarcodeWithCrop(imageDataUrl);
          let barcodeText = barcodeResult.text;
          let detectedCodeType = normalizeCodeType(barcodeResult.codeType);
          const { text, productName: scannedName, productNameConfidence, detectedTextStore } = await scanText(imageDataUrl);
          // 画像からのバーコード読み取りが失敗した場合、印字されている数字をOCRで拾って代用する
          // （ファミマの28桁のような密なバーコードは画像解像度不足で失敗しやすいため）
          if (!barcodeText && detectedCodeType !== "qr") {
            barcodeText = extractBarcodeNumberGuess(text);
            if (barcodeText) detectedCodeType = "barcode";
          }
          const detectedStore = detectedCodeType === "qr" ? "" : detectStoreFromBarcode(barcodeText) || detectedTextStore;
          const detectedDate = extractExpiryDate(text);
          const detectedName = productNameConfidence === "high" ? scannedName : "";
          const suggestedName = productNameConfidence === "low" ? scannedName : "";
          const dup = barcodeText
            ? findDuplicateCoupon(coupons, barcodeText, coupon.id, detectedCodeType)
            : null;

          // 店舗まで判別でき、重複でもない画像は、その場で未整理から
          // 該当店舗の未使用一覧へ振り分ける。要確認のものだけ未整理に残す。
          const canAutoRegister = !!detectedStore && !dup && !!detectedName;
          toSave = {
            ...toSave,
            barcode: detectedCodeType === "qr"
              ? resolveQrCode(barcodeText, toSave.barcode, toSave.codeType)
              : normalizeScannedCode(barcodeText, detectedCodeType),
            codeType: detectedCodeType || null,
            barcodeImageDataUrl: barcodeResult.barcodeImageDataUrl || null,
            couponPreviewImageDataUrl:
              barcodeResult.couponPreviewImageDataUrl || null,
            store: detectedStore || "",
            expiresAt: detectedDate || "",
            productName: detectedName || "",
            productNameCandidate: suggestedName || "",
            autoScanned: true,
            inbox: !canAutoRegister,
            updatedAt: new Date().toISOString(),
          };
        } catch (e) {
          console.error("[quickAdd] 自動読み取りに失敗しました", e);
          toSave = { ...toSave, autoScanned: true };
        }

        // 読み取り結果と振り分けを、画像圧縮・クラウド保存の完了前にも画面へ反映する。
        setCoupons((prev) => prev.map((c) => (c.id === coupon.id ? toSave : c)));

        try {
          toSave = { ...toSave, imageDataUrl: await compressImageForStorage(imageDataUrl) };
        } catch (e) {
          console.error("[quickAdd] 画像の圧縮に失敗しました", e);
        }
      }
      try {
        await saveCouponToCloud(toSave);
      } catch (e) {
        console.error("[quickAdd] 保存に失敗しました", e);
        notify("クラウドへの保存に失敗しました。通信環境を確認してもう一度お試しください。");
      }
    })();
  }

  function updateCoupon(updated) {
    setCoupons((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    setOpenCoupon(updated);
    saveCouponToCloud(updated).catch((e) => {
      console.error("[updateCoupon] 保存に失敗しました", e);
      notify("クラウドへの保存に失敗しました。通信環境を確認してもう一度お試しください。");
    });
  }

  function deleteCoupon(id) {
    setCoupons((prev) => prev.filter((c) => c.id !== id));
    closeCouponDetail();
    deleteCouponFromCloud(id).catch((e) => {
      console.error("[deleteCoupon] 削除に失敗しました", e);
      notify("クラウドでの削除に失敗しました。通信環境を確認してもう一度お試しください。");
    });
  }

  // 未整理のスクショ付きクーポンをまとめて自動読み取りする
  // 追加時に解析済みでも、商品名・店舗・期限・バーコードのいずれかが空なら
  // 改善後のOCRで再解析する。すべて取得済みの券だけを対象外にする。
  async function bulkScanInbox({ couponIds = null, showResult = true } = {}) {
    const targetIdSet = couponIds ? new Set(couponIds) : null;
    const targets = coupons.filter(
      (c) =>
        (!targetIdSet || targetIdSet.has(c.id)) &&
        c.inbox &&
        c.imageDataUrl &&
        (!c.autoScanned ||
          !c.productName ||
          !c.store ||
          !c.expiresAt ||
          !c.barcode ||
          (!c.productImageDataUrl &&
            (!c.barcodeImageDataUrl || !c.couponPreviewImageDataUrl)))
    );
    if (!targets.length) {
      if (showResult) notify("再読み取りが必要な未整理クーポンはありません。");
      return;
    }

    setBulkScanProgress({ done: 0, total: targets.length });
    let dupCount = 0;
    let autoMovedCount = 0;
    let confidentNameCount = 0;
    let candidateCount = 0;
    // 同じバッチ内に同じクーポンが複数枚あっても重複判定できるよう、
    // 保存するたびに手元のリストも更新しながら進める
    let knownCoupons = [...coupons];

    for (let i = 0; i < targets.length; i++) {
      const c = targets[i];
      try {
        const barcodeResult = await scanBarcodeWithCrop(c.imageDataUrl);
        let barcodeText = barcodeResult.text;
        let detectedCodeType = normalizeCodeType(barcodeResult.codeType);
        const { text, productName: scannedName, productNameConfidence, detectedTextStore } = await scanText(c.imageDataUrl);
        if (!barcodeText && detectedCodeType !== "qr") {
          barcodeText = extractBarcodeNumberGuess(text);
          if (barcodeText) detectedCodeType = "barcode";
        }
        const detectedStore = detectedCodeType === "qr" ? "" : detectStoreFromBarcode(barcodeText) || detectedTextStore;
        const detectedDate = extractExpiryDate(text);
        const detectedName = productNameConfidence === "high" ? scannedName : "";
        const suggestedName = productNameConfidence === "low" ? scannedName : "";
        const dup = barcodeText
          ? findDuplicateCoupon(knownCoupons, barcodeText, c.id, detectedCodeType)
          : null;

        if (detectedName) confidentNameCount++;
        if (suggestedName) candidateCount++;
        if (dup) dupCount++;

        // 店舗が判別でき、かつ重複の疑いがない＝読み取りがうまくいったものは
        // そのまま未使用へ自動登録する。判別できなかったもの・重複の疑いがあるものは
        // ユーザーの確認が必要なため未整理に残す。
        const canAutoRegister = !!detectedStore && !dup && !!detectedName;
        if (canAutoRegister) autoMovedCount++;

        const updated = {
          ...c,
          store: normalizeStoreKey(c.store) || detectedStore || "",
          expiresAt: c.expiresAt || detectedDate || "",
          productName: detectedName || c.productName || "",
          productNameCandidate: detectedName ? "" : suggestedName || c.productNameCandidate || "",
          barcode:
            (detectedCodeType === "qr"
              ? resolveQrCode(barcodeText, c.barcode, c.codeType)
              : (barcodeText && normalizeScannedCode(barcodeText, detectedCodeType)) || c.barcode) || "",
          codeType: detectedCodeType || normalizeCodeType(c.codeType) || null,
          barcodeImageDataUrl:
            (!c.productImageDataUrl && barcodeResult.barcodeImageDataUrl) ||
            c.barcodeImageDataUrl ||
            null,
          couponPreviewImageDataUrl:
            (!c.productImageDataUrl && barcodeResult.couponPreviewImageDataUrl) ||
            c.couponPreviewImageDataUrl ||
            null,
          autoScanned: true,
          inbox: canAutoRegister ? false : c.inbox,
          updatedAt: new Date().toISOString(),
        };
        await saveCouponToCloud(updated);
        knownCoupons = knownCoupons.map((x) => (x.id === updated.id ? updated : x));
      } catch (e) {
        console.error("[bulkScanInbox] 読み取りに失敗しました", c.id, e);
      }
      setBulkScanProgress({ done: i + 1, total: targets.length });
    }

    setBulkScanProgress(null);
    const needsReview = targets.length - autoMovedCount;
    const summary =
      `${targets.length}件を読み取りました（商品名を確定: ${confidentNameCount}件` +
      (candidateCount ? `、確認候補: ${candidateCount}件` : "") +
      `、未使用に自動登録: ${autoMovedCount}件` +
      (needsReview
        ? `、要確認のため未整理に残したもの: ${needsReview}件${dupCount ? `／うち重複の疑い: ${dupCount}件` : ""}`
        : "") +
      "）。";
    if (showResult) {
      window.alert(summary);
    } else {
      notify(
        `LINEからの${targets.length}件を自動で読み取りました。` +
          (needsReview ? `うち${needsReview}件は確認のため未整理に残しています。` : "")
      );
    }
  }

  // LINE webhookで届いた未読取画像は同期された時点で自動処理する。
  // 1回の受信で失敗しても描画・同期のたびにループしないようIDを記録する。
  useEffect(() => {
    if (!loaded || bulkScanProgress) return;
    const couponIds = takePendingLineScanIds(coupons, autoLineScanAttemptedRef.current);
    if (couponIds.length) {
      void bulkScanInbox({ couponIds, showResult: false });
    }
  }, [coupons, loaded, bulkScanProgress]);

  // 選択したクーポンをまとめて読み取り直す。
  // 商品名は高信頼度の読み取りだけ反映し、弱い結果は確認候補として分けて保存する。
  // 店舗・バーコードは手で直している可能性があるため、空のときだけ埋める。
  async function bulkScanSelected() {
    const targets = coupons.filter((c) => selectedIds.includes(c.id) && c.imageDataUrl);
    if (!targets.length) {
      notify("画像のあるクーポンを選んでください。");
      return;
    }

    setBulkScanProgress({ done: 0, total: targets.length });
    let nameCount = 0;
    let candidateCount = 0;
    let dateCount = 0;

    for (let i = 0; i < targets.length; i++) {
      const c = targets[i];
      try {
        const barcodeResult = await scanBarcodeWithCrop(c.imageDataUrl);
        let barcodeText = barcodeResult.text;
        let detectedCodeType = normalizeCodeType(barcodeResult.codeType);
        const { text, productName: scannedName, productNameConfidence, detectedTextStore } = await scanText(c.imageDataUrl);
        if (!barcodeText && detectedCodeType !== "qr") {
          barcodeText = extractBarcodeNumberGuess(text);
          if (barcodeText) detectedCodeType = "barcode";
        }
        const detectedStore = detectedCodeType === "qr" ? "" : detectStoreFromBarcode(barcodeText) || detectedTextStore;
        const detectedDate = extractExpiryDate(text);
        const detectedName = productNameConfidence === "high" ? scannedName : "";
        const suggestedName = productNameConfidence === "low" ? scannedName : "";

        if (detectedName) nameCount++;
        if (suggestedName) candidateCount++;
        if (detectedDate) dateCount++;

        await saveCouponToCloud({
          ...c,
          productName: detectedName || c.productName || "",
          productNameCandidate: detectedName ? "" : suggestedName || c.productNameCandidate || "",
          store: normalizeStoreKey(c.store) || detectedStore || "",
          expiresAt: detectedDate || c.expiresAt || "",
          barcode:
            (detectedCodeType === "qr"
              ? resolveQrCode(barcodeText, c.barcode, c.codeType)
              : c.barcode || normalizeScannedCode(barcodeText, detectedCodeType)) || "",
          codeType: detectedCodeType || normalizeCodeType(c.codeType) || null,
          barcodeImageDataUrl:
            (!c.productImageDataUrl && barcodeResult.barcodeImageDataUrl) ||
            c.barcodeImageDataUrl ||
            null,
          couponPreviewImageDataUrl:
            (!c.productImageDataUrl && barcodeResult.couponPreviewImageDataUrl) ||
            c.couponPreviewImageDataUrl ||
            null,
          updatedAt: new Date().toISOString(),
        });
      } catch (e) {
        console.error("[bulkScanSelected] 読み取りに失敗しました", c.id, e);
      }
      setBulkScanProgress({ done: i + 1, total: targets.length });
    }

    setBulkScanProgress(null);
    setSelectedIds([]);
    // 読み取れなかったぶんは既存の商品名を残す仕様なので、
    // 黙っていると「押したのに直らない」に見える。件数をはっきり伝える。
    const failed = targets.length - nameCount;
    notify(
      `${targets.length}件を読み取り直しました（商品名を確定: ${nameCount}件、確認候補: ${candidateCount}件、期限: ${dateCount}件を更新）。` +
        (failed ? `${failed}件は確定できていません。候補表示を確認するか、手入力してください。` : "")
    );
  }

  function toggleSelected(id) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  // 選択したクーポンをまとめて使用済みにする
  function markSelectedAsUsed() {
    const targets = coupons.filter((c) => selectedIds.includes(c.id) && c.status !== "used");
    if (!targets.length) return;
    const ok = window.confirm(`選択した${targets.length}件をまとめて使用済みにしますか？`);
    if (!ok) return;
    const now = new Date().toISOString();
    const updatedList = targets.map((c) => ({
      ...c,
      status: "used",
      inbox: false,
      usedAt: now,
      updatedAt: now,
    }));
    setCoupons((prev) =>
      prev.map((c) => updatedList.find((u) => u.id === c.id) || c)
    );
    let saveErrorNotified = false;
    updatedList.forEach((u) => {
      saveCouponToCloud(u).catch((e) => {
        console.error("[markSelectedAsUsed] 保存に失敗しました", u.id, e);
        if (!saveErrorNotified) {
          saveErrorNotified = true;
          notify("一部のクーポンをクラウドに保存できませんでした。通信環境を確認してください。");
        }
      });
    });
    setSelectedIds([]);
  }

  const urgentCoupons = useMemo(() => {
    return coupons.filter((c) => {
      if (computeStatus(c) !== "unused") return false;
      const d = daysUntil(c.expiresAt);
      return d !== null && d <= 2;
    });
  }, [coupons]);

  // LINE取り込みで届いた、未読取または読み取り項目が不足している未整理クーポンの数。
  // 手動追加分は追加時に背景で解析されるため対象外（解析中の数秒間バナーが
  // 点滅するのを避ける）。LINE経由の未読取分はこのバナーから読み取ってもらう。
  const pendingScanCount = useMemo(
    () =>
      coupons.filter(
        (c) =>
          c.source === "line" &&
          c.inbox &&
          c.imageDataUrl &&
          (!c.autoScanned || !c.productName || !c.store || !c.expiresAt || !c.barcode) &&
          !isHiddenByAge(c)
      ).length,
    [coupons]
  );

  const filtered = useMemo(() => {
    let list = coupons.filter((c) => !isHiddenByAge(c)).map((c) => ({ ...c, _status: computeStatus(c) }));
    list = list.filter((c) => c._status === tab);
    if (storeFilter !== "all") list = list.filter((c) => c.store === storeFilter);
    if (daysFilter) {
      const limit = Number(daysFilter);
      list = list.filter((c) => {
        const d = daysUntil(c.expiresAt);
        return d !== null && d >= 0 && d <= limit;
      });
    }
    if (sortKey === "product") return sortCouponsByProduct(list);
    list.sort((a, b) => {
      if (sortKey === "created") return createdAtMs(b) - createdAtMs(a);
      if (sortKey === "createdAsc") return createdAtMs(a) - createdAtMs(b);
      // 期限順（デフォルト）: 未整理（貼っただけ）は新しい順で先頭に、それ以外は期限が近い順
      if (a.inbox !== b.inbox) return a.inbox ? -1 : 1;
      if (a.inbox && b.inbox) return createdAtMs(b) - createdAtMs(a);
      const da = a.expiresAt ? new Date(a.expiresAt).getTime() : Infinity;
      const db = b.expiresAt ? new Date(b.expiresAt).getTime() : Infinity;
      return da - db;
    });
    return list;
  }, [coupons, tab, storeFilter, daysFilter, sortKey]);

  const openIndex = openCoupon ? filtered.findIndex((c) => c.id === openCoupon.id) : -1;

  // 使用済み操作の直前に現在の一覧から次の券を確保しておく。更新後は現在の券が
  // 未使用タブから外れるため、先に確保しないと次の券を特定できなくなる。
  function markOpenCouponUsedAndAdvance(updatedCoupon) {
    if (!updatedCoupon || detailPageMovingRef.current) return;
    const currentIndex = filtered.findIndex((c) => c.id === updatedCoupon.id);
    const nextCoupon = currentIndex >= 0 ? filtered[currentIndex + 1] : null;
    updateCoupon(updatedCoupon);
    if (nextCoupon) moveCouponDetail(nextCoupon, "used");
  }

  const counts = useMemo(() => {
    const c = { inbox: 0, unused: 0, used: 0, expired: 0 };
    coupons.forEach((cp) => {
      if (isHiddenByAge(cp)) return;
      c[computeStatus(cp)] += 1;
    });
    return c;
  }, [coupons]);

  const tabs = [
    { key: "inbox", label: "未整理", count: counts.inbox },
    { key: "unused", label: "未使用", count: counts.unused },
    { key: "used", label: "使用済み", count: counts.used },
    { key: "expired", label: "期限切れ", count: counts.expired },
  ];

  const storeFilters = [
    { key: "all", label: "すべて" },
    ...STORES.map((s) => ({ key: s.key, label: s.short })),
  ];

  return (
    <div
      style={{
        "--page-bg": COLORS.paper,
        minHeight: "100vh",
        background: COLORS.paper,
        backgroundImage:
          "radial-gradient(circle at 1px 1px, rgba(91,74,72,0.06) 1px, transparent 0)",
        backgroundSize: "16px 16px",
        fontFamily: "'M PLUS Rounded 1c', sans-serif",
        paddingBottom: 100,
      }}
    >
      {/* ヘッダー */}
      <header style={{ padding: "22px 18px 14px", display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <Ticket size={20} color={COLORS.forest} />
            <span style={{ fontFamily: "'M PLUS Rounded 1c', sans-serif", fontSize: 11, color: COLORS.muted, letterSpacing: "0.1em" }}>
              COUPON MANAGER
            </span>
            <span style={{ fontFamily: "'M PLUS Rounded 1c', sans-serif", fontSize: 10, color: COLORS.muted, whiteSpace: "nowrap" }}>
              更新 {fmtDateShort(BUILD_DATE)}
            </span>
          </div>
          <h1
            style={{
              fontFamily: "'Zen Maru Gothic', sans-serif",
              fontWeight: 800,
              fontSize: 26,
              color: COLORS.ink,
              margin: 0,
            }}
          >
            クーポン管理
          </h1>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <a
            className="family-portal-link"
            href={FAMILY_PORTAL_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="家族ポータルを開く"
            style={{
              height: 40,
              boxSizing: "border-box",
              padding: "0 10px",
              borderRadius: 12,
              border: `1.5px solid ${COLORS.line}`,
              background: "#FFF9F6",
              color: COLORS.ink,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              textDecoration: "none",
              whiteSpace: "nowrap",
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontWeight: 700,
              fontSize: 11,
            }}
          >
            <ExternalLink size={15} color={COLORS.forest} />
            <span className="family-portal-label">家族ポータル</span>
          </a>
          <button
            onClick={() => window.location.reload()}
            aria-label="データを更新"
            style={{
              width: 40,
              height: 40,
              borderRadius: "50%",
              border: `1.5px solid ${COLORS.line}`,
              background: "#FFF9F6",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <RefreshCw size={17} color={COLORS.ink} />
          </button>
        </div>
      </header>

      {/* クラウド同期エラーのお知らせ（復旧するまで表示し続ける） */}
      {syncError && (
        <div style={{ padding: "0 18px 14px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              border: `1.5px solid ${COLORS.crimson}`,
              background: COLORS.crimsonSoft,
              borderRadius: 12,
              padding: "10px 12px",
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontFamily: "'M PLUS Rounded 1c', sans-serif",
                  fontWeight: 700,
                  fontSize: 13,
                  color: COLORS.crimson,
                  marginBottom: 2,
                }}
              >
                クラウドと同期できていません
              </div>
              <div style={{ fontFamily: "'M PLUS Rounded 1c', sans-serif", fontSize: 12, color: COLORS.ink }}>
                表示が古い可能性があります。通信環境を確認してください。
              </div>
            </div>
            <button
              onClick={() => window.location.reload()}
              style={{
                flexShrink: 0,
                padding: "8px 12px",
                borderRadius: 10,
                border: "none",
                background: COLORS.crimson,
                color: "#FFFDFB",
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontWeight: 700,
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              再読み込み
            </button>
          </div>
        </div>
      )}

      {/* 期限が近いクーポンのお知らせ */}
      {loaded && !expiryBannerDismissed && urgentCoupons.length > 0 && (
        <div style={{ padding: "0 18px 14px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 10,
              border: `1.5px solid ${COLORS.crimson}`,
              background: COLORS.crimsonSoft,
              borderRadius: 12,
              padding: "10px 12px",
            }}
          >
            <Clock size={16} color={COLORS.crimson} style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontFamily: "'M PLUS Rounded 1c', sans-serif",
                  fontWeight: 700,
                  fontSize: 13,
                  color: COLORS.crimson,
                  marginBottom: 2,
                }}
              >
                期限が近いクーポンが{urgentCoupons.length}件あります
              </div>
              <div
                style={{
                  fontFamily: "'M PLUS Rounded 1c', sans-serif",
                  fontSize: 12,
                  color: COLORS.ink,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {urgentCoupons.map((c) => displayName(c)).join("、")}
              </div>
            </div>
            <button
              onClick={() => setExpiryBannerDismissed(true)}
              style={{
                flexShrink: 0,
                width: 26,
                height: 26,
                borderRadius: "50%",
                border: "none",
                background: "transparent",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
              aria-label="お知らせを閉じる"
            >
              <X size={15} color={COLORS.crimson} />
            </button>
          </div>
        </div>
      )}

      {/* 読み取り待ち（LINE取り込みなど）のお知らせ */}
      {loaded && pendingScanCount > 0 && (
        <div style={{ padding: "0 18px 14px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              border: `1.5px solid ${COLORS.amber}`,
              background: COLORS.amberSoft,
              borderRadius: 12,
              padding: "10px 12px",
            }}
          >
            <ScanLine size={16} color={COLORS.amber} style={{ flexShrink: 0 }} />
            <div
              style={{
                flex: 1,
                minWidth: 0,
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontWeight: 700,
                fontSize: 13,
                color: COLORS.amber,
              }}
            >
              読み取り待ちのクーポンが{pendingScanCount}件あります
            </div>
            <button
              onClick={() => {
                setTab("inbox");
                bulkScanInbox();
              }}
              disabled={!!bulkScanProgress}
              style={{
                flexShrink: 0,
                padding: "8px 12px",
                borderRadius: 10,
                border: "none",
                background: bulkScanProgress ? COLORS.line : COLORS.amber,
                color: "#FFFDFB",
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontWeight: 700,
                fontSize: 12,
                cursor: bulkScanProgress ? "not-allowed" : "pointer",
              }}
            >
              {bulkScanProgress
                ? `読み取り中…${bulkScanProgress.done}/${bulkScanProgress.total}`
                : "まとめて読み取る"}
            </button>
          </div>
        </div>
      )}

      {/* 期限で絞り込み＋並び替え */}
      <div style={{ padding: "0 18px 14px", display: "flex", gap: 8 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: "#FFF9F6",
            border: `1.5px solid ${COLORS.line}`,
            borderRadius: 10,
            padding: "9px 12px",
            flex: 1,
            minWidth: 0,
          }}
        >
          <Clock size={15} color={COLORS.muted} style={{ flexShrink: 0 }} />
          <select
            value={daysFilter}
            onChange={(e) => setDaysFilter(e.target.value)}
            style={{
              border: "none",
              outline: "none",
              background: "transparent",
              flex: 1,
              minWidth: 0,
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontSize: 14,
              color: COLORS.ink,
            }}
          >
            <option value="">期限：すべて表示</option>
            <option value="3">3日以内</option>
            <option value="7">7日以内</option>
            <option value="14">14日以内</option>
            <option value="30">30日以内</option>
          </select>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: "#FFF9F6",
            border: `1.5px solid ${COLORS.line}`,
            borderRadius: 10,
            padding: "9px 12px",
            flex: 1,
            minWidth: 0,
          }}
        >
          <ArrowUpDown size={15} color={COLORS.muted} style={{ flexShrink: 0 }} />
          <select
            aria-label="並び順"
            value={sortKey}
            onChange={(e) => {
              setSortKey(e.target.value);
              localStorage.setItem("coupons:sortKey", e.target.value);
            }}
            style={{
              border: "none",
              outline: "none",
              background: "transparent",
              flex: 1,
              minWidth: 0,
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontSize: 14,
              color: COLORS.ink,
            }}
          >
            <option value="product">同じ商品をまとめる</option>
            <option value="expiry">期限が近い順</option>
            <option value="created">追加が新しい順</option>
            <option value="createdAsc">追加が古い順</option>
          </select>
        </div>
      </div>

      {/* タブ（4つを横スクロールなしでモバイル幅に収める） */}
      <div style={{ display: "flex", gap: 5, padding: "0 18px 10px" }}>
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 3,
              padding: "8px 2px",
              borderRadius: 999,
              border: `1.5px solid ${tab === t.key ? COLORS.ink : COLORS.line}`,
              background: tab === t.key ? COLORS.ink : "transparent",
              color: tab === t.key ? COLORS.paper : COLORS.muted,
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontWeight: 700,
              fontSize: 12,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {t.label}
            <span
              style={{
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontSize: 10,
                opacity: 0.8,
              }}
            >
              {t.count}
            </span>
          </button>
        ))}
      </div>

      {/* 店舗フィルタ */}
      <div style={{ display: "flex", gap: 6, padding: "0 18px 16px", overflowX: "auto" }}>
        {storeFilters.map((s) => (
          <button
            key={s.key}
            onClick={() => setStoreFilter(s.key)}
            style={{
              flexShrink: 0,
              padding: "6px 12px",
              borderRadius: 999,
              border: `1.5px solid ${storeFilter === s.key ? COLORS.forest : COLORS.line}`,
              background: storeFilter === s.key ? COLORS.forestSoft : "transparent",
              color: storeFilter === s.key ? COLORS.forest : COLORS.muted,
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontWeight: 700,
              fontSize: 12,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* まとめて自動読み取り／まとめて選択 */}
      {tab === "inbox" && (filtered.length > 0 || bulkScanProgress) && (
        <div
          style={{
            padding: "0 18px 12px",
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          <button
            onClick={bulkScanInbox}
            disabled={!!bulkScanProgress}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "7px 12px",
              borderRadius: 999,
              border: `1.5px solid ${COLORS.forest}`,
              background: bulkScanProgress ? COLORS.line : COLORS.forestSoft,
              color: COLORS.forest,
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontWeight: 700,
              fontSize: 12,
              cursor: bulkScanProgress ? "not-allowed" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            <ScanLine size={13} />
            {bulkScanProgress
              ? `読み取り中…${bulkScanProgress.done}/${bulkScanProgress.total}`
              : "まとめて自動読み取り"}
          </button>
        </div>
      )}

      {/* 一覧 */}
      <div style={{ padding: "0 18px", display: "flex", flexDirection: "column", gap: 10 }}>
        {!loaded ? (
          <div style={{ textAlign: "center", color: COLORS.muted, padding: "40px 0", fontSize: 13 }}>
            読み込み中…
          </div>
        ) : filtered.length === 0 ? (
          <div
            style={{
              textAlign: "center",
              color: COLORS.muted,
              padding: "50px 20px",
              fontSize: 13,
              lineHeight: 1.8,
            }}
          >
            <Ticket size={28} color={COLORS.line} style={{ marginBottom: 10 }} />
            <div>クーポンがありません。</div>
            <div>下の「とりあえず貼るだけ」から追加してください。</div>
          </div>
        ) : (
          filtered.map((c) => (
            <TicketCard
              key={c.id}
              coupon={c}
              onOpen={openCouponDetail}
              selected={selectedIds.includes(c.id)}
              onToggleSelect={toggleSelected}
            />
          ))
        )}
      </div>

      {/* 選択中の操作バー（1件でも選ぶと出る） */}
      {selectedIds.length > 0 && (
        <div
          style={{
            position: "fixed",
            left: 0,
            right: 0,
            bottom: 0,
            background: COLORS.paper,
            borderTop: `1.5px solid ${COLORS.line}`,
            padding: "12px 18px",
            paddingBottom: "calc(12px + env(safe-area-inset-bottom))",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            zIndex: 40,
          }}
        >
          <span
            style={{
              fontFamily: "'M PLUS Rounded 1c', sans-serif",
              fontSize: 13,
              fontWeight: 700,
              color: COLORS.ink,
            }}
          >
            {bulkScanProgress
              ? `読み取り中…${bulkScanProgress.done}/${bulkScanProgress.total}`
              : `${selectedIds.length}件選択中`}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={() => setSelectedIds([])}
              disabled={!!bulkScanProgress}
              style={{
                padding: "10px 14px",
                borderRadius: 10,
                border: `1px solid ${COLORS.line}`,
                background: "transparent",
                color: COLORS.muted,
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontWeight: 700,
                fontSize: 13,
                cursor: bulkScanProgress ? "not-allowed" : "pointer",
              }}
            >
              キャンセル
            </button>
            <button
              onClick={bulkScanSelected}
              disabled={!!bulkScanProgress}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                padding: "10px 14px",
                borderRadius: 10,
                border: `1.5px solid ${COLORS.forest}`,
                background: bulkScanProgress ? COLORS.line : COLORS.forestSoft,
                color: COLORS.forest,
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontWeight: 700,
                fontSize: 13,
                cursor: bulkScanProgress ? "not-allowed" : "pointer",
              }}
            >
              <ScanLine size={14} />
              読み取り直す
            </button>
            <button
              onClick={markSelectedAsUsed}
              disabled={selectedIds.length === 0 || !!bulkScanProgress}
              style={{
                padding: "10px 14px",
                borderRadius: 10,
                border: "none",
                background: selectedIds.length && !bulkScanProgress ? COLORS.crimson : COLORS.line,
                color: COLORS.paper,
                fontFamily: "'M PLUS Rounded 1c', sans-serif",
                fontWeight: 700,
                fontSize: 13,
                cursor: selectedIds.length && !bulkScanProgress ? "pointer" : "not-allowed",
              }}
            >
              使用済みに
            </button>
          </div>
        </div>
      )}

      {openCoupon && (
        <DetailModal
          key={openCoupon.id}
          coupon={coupons.find((c) => c.id === openCoupon.id) || openCoupon}
          coupons={coupons}
          onClose={closeCouponDetail}
          onUpdate={updateCoupon}
          onDelete={deleteCoupon}
          onMarkUsed={markOpenCouponUsedAndAdvance}
          onPrev={
            openIndex > 0
              ? () => moveCouponDetail(filtered[openIndex - 1], "prev")
              : null
          }
          onNext={
            openIndex >= 0 && openIndex < filtered.length - 1
              ? () => moveCouponDetail(filtered[openIndex + 1], "next")
              : null
          }
          position={openIndex >= 0 ? { index: openIndex, total: filtered.length } : null}
          pageTransition={detailPageTransition}
        />
      )}

      {/* とりあえず貼るだけ（未整理へ／画面下部固定。選択中は操作バーを優先） */}
      {selectedIds.length === 0 && <QuickAddBar onQuickAdd={quickAdd} />}

      {/* エラートースト（画面上部・自動で消える） */}
      {toasts.length > 0 && (
        <div
          style={{
            position: "fixed",
            top: "calc(8px + env(safe-area-inset-top))",
            left: 18,
            right: 18,
            zIndex: 80,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 10,
                border: `1.5px solid ${COLORS.crimson}`,
                background: COLORS.crimsonSoft,
                borderRadius: 12,
                padding: "10px 12px",
                boxShadow: "0 4px 16px rgba(91,74,72,0.15)",
              }}
            >
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontFamily: "'M PLUS Rounded 1c', sans-serif",
                  fontWeight: 700,
                  fontSize: 13,
                  color: COLORS.crimson,
                }}
              >
                {t.message}
              </span>
              <button
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                aria-label="通知を閉じる"
                style={{
                  flexShrink: 0,
                  width: 24,
                  height: 24,
                  borderRadius: "50%",
                  border: "none",
                  background: "transparent",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <X size={15} color={COLORS.crimson} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
