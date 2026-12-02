// @ts-nocheck
// ↑ 这是一个从预览页逐行移植过来的 canvas 引擎：内部全是命令式的几何计算，
//   逐项补类型只会让它更难改。对外边界（FogSplashConfig / Options / Handle）
//   是严格类型的，唯一的消费方 components/splash/fog-glass.tsx 也是严格类型的，
//   所以类型安全只在这一层让开，不影响别处。
//
// lib/splash-fog-engine.ts
// 「雾玻璃 · 雨碎字」开屏引擎 —— 零依赖、纯 Canvas 2D。
//
// 用户定稿的五条行为：
//   1. 底：粉百合壁纸被一层湿玻璃压住（柔焦 + 极淡白雾 + 水珠 + 微光）
//   2. 雨：细斜雨丝下落，路过哪行字就把那几个字打散、坠下、化成雾
//   3. 轻点：以落点为心把附近的字炸开（带回弹 + 涟漪 + 雾团）
//   4. 双击任意处：进入（右下角箭头仍然保留，作兜底/无障碍）
//   5. 进入：字先散 → 雾从落点被啃掉 → 壁纸由虚转实
//
// 注意：
//   · 用户明确要求「背景就用粉百合，能清晰就清晰」，所以 glassBlur/fog 的默认值
//     都被压得很低；字底那层暖墨（scrim）是为了白字在浅色花瓣上仍可读。
//   · 这个文件不依赖 React，预览页（preview.html）和线上组件共用同一份逻辑。
//   · 所有重活（壁纸/雾膜/水珠/精灵图）在初始化时烘一次，每帧只做合成 + 几十个字的绘制。
//   · 对外只有 createFogSplash / FOG_SPLASH_DEFAULTS 两个出口。

export type FogSplashConfig = {
  /** 壁纸地址（线上 /splash/lily.jpg） */
  bgUrl: string;
  /** 三行文案：品牌小字 / 主句 / 副句 */
  lines: string[];
  /** 玻璃柔焦半径（px，逻辑像素） */
  glassBlur: number;
  /** 白雾膜浓度 0~1 */
  fog: number;
  /** 雨量倍率 0~2 */
  rain: number;
  /** 碎字重力倍率 0.4~2.5 */
  gravity: number;
  /** 整体字号倍率 0.8~1.4 */
  textSize: number;
  /** 字的不透明度 0.5~1 */
  textAlpha: number;
  /** 字距倍率 0~1.6 */
  tracking: number;
  /** 冷/暖：0 = 冷白雾，1 = 暖粉雾 */
  warm: number;
  /** 字底暖墨浓度 0~1 */
  scrim: number;
};

export type FogSplashOptions = {
  bgUrl?: string;
  cfg?: Partial<FogSplashConfig>;
  /** 预览页用来显示调参面板/重播按钮 */
  preview?: boolean;
  /** 雾散结束（也就是真正该进入 App 的那一刻） */
  onEnter?: () => void;
};

export type FogSplashHandle = {
  /** 主动触发「雾散」。不传坐标就用屏幕中心。 */
  enter: () => void;
  /** 调参：改完立刻重建需要的图层 */
  update: (patch: Partial<FogSplashConfig>) => void;
  destroy: () => void;
  config: FogSplashConfig;
  /** 仅供预览页自检：确定性快进到第 seconds 秒（无头浏览器不驱动 rAF） */
  _seek: (seconds: number) => void;
  /** 仅供预览页自检用 */
  _state: unknown;
  _dispose: () => void;
};

/** 引擎内部状态是动态几何，只在对外边界上做类型约束 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FogState = any;

// ── 小工具 ────────────────────────────────────────────────────────────────
  const FONT_STACK =
    '"Songti SC","Noto Serif SC","Source Han Serif SC","Source Han Serif","STSong","SimSun",serif';

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const rint = (a, b) => Math.floor(rnd(a, b + 1));
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  };

  function makeCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  // 显著性噪声：溶解用的「雾被啃掉」的那种不规则边缘
  function hash2(x, y) {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  }
  function vnoise(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    return lerp(
      lerp(hash2(xi, yi), hash2(xi + 1, yi), u),
      lerp(hash2(xi, yi + 1), hash2(xi + 1, yi + 1), u),
      v
    );
  }
  function fbm(x, y) {
    return (
      vnoise(x, y) * 0.6 +
      vnoise(x * 2.1 + 5.2, y * 2.1 + 1.3) * 0.3 +
      vnoise(x * 4.3 + 9.1, y * 4.3 + 7.7) * 0.1
    );
  }

  // ── 默认参数（预览页调参面板会实时改这些） ──────────────────────────────
  const DEFAULTS: FogSplashConfig = {
    /** 壁纸地址（预览页塞 base64，线上是 /splash/xxx.jpg） */
    bgUrl: "",
    /** 三行文案：品牌小字 / 主句 / 副句 */
    lines: ["小 手 机", "我把想念藏在字里行间", "可雨一落 · 字句松散"],
    /** 玻璃柔焦半径（px，逻辑像素）。用户要「能清晰就清晰」，所以压得很低 */
    glassBlur: 0.9,
    /** 白雾膜的浓度 0~1。只留薄薄一层水汽，主题是花瓣本身 */
    fog: 0.13,
    /** 雨量倍率 0~2 */
    rain: 1.1,
    /** 碎字重力倍率 0.4~2.5 */
    gravity: 1,
    /** 整体字号倍率 0.8~1.4 */
    textSize: 1,
    /** 字的不透明度 0.5~1 */
    textAlpha: 0.97,
    /** 字距倍率 0~1.6 */
    tracking: 1,
    /** 冷/暖：0 = 冷白雾，1 = 暖粉雾 */
    warm: 0.55,
    /** 字底暖墨的浓度 0~1（保证白字在浅色花瓣上可读） */
    scrim: 0.55,
  };

  // ── 引擎主体 ─────────────────────────────────────────────────────────────
  export function createFogSplash(container: HTMLElement, options?: FogSplashOptions): FogSplashHandle {
    const opts = options || ({} as FogSplashOptions);
    const cfg = Object.assign({}, DEFAULTS, opts.cfg || {});
    const onEnter = typeof opts.onEnter === "function" ? opts.onEnter : () => {};

    // ── DOM ──
    const canvas = document.createElement("canvas");
    canvas.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:manipulation;cursor:pointer";
    container.appendChild(canvas);

    const hint = document.createElement("div");
    hint.textContent = "轻点打散 · 双击进入";
    // bottom 用固定 px 而不是百分比：右下角那个进入箭头固定在 bottom:36px，
    // 提示条必须永远停在它上方，不能在不同屏幕高度上被它压住。
    hint.style.cssText =
      "position:absolute;left:0;right:0;bottom:96px;display:flex;justify-content:center;pointer-events:none;z-index:4";
    hint.innerHTML =
      '<span style="' +
      "display:inline-block;padding:8px 19px 8px 22px;border-radius:999px;" +
      "background:rgba(255,252,253,.7);" +
      "box-shadow:0 1px 0 rgba(255,255,255,.85) inset,0 0 0 1px rgba(255,255,255,.5),0 3px 14px rgba(122,52,72,.16);" +
      "backdrop-filter:blur(7px);-webkit-backdrop-filter:blur(7px);" +
      "color:#6d2b41;font:400 11px/1.5 " + FONT_STACK + ";letter-spacing:.3em;text-indent:.3em;" +
      "text-shadow:0 1px 0 rgba(255,255,255,.65);" +
      '">轻点打散 · 双击进入</span>';
    hint.style.opacity = "0";
    hint.style.transition = "opacity 1.1s ease";
    container.appendChild(hint);

    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
    const reduceMotion =
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

    // ── 状态 ──
    const S: FogState = {
      W: 0,
      H: 0,
      DPR: 1,
      img: null,
      bgSoft: null, // 柔焦壁纸（雾下）
      bgSharp: null, // 清晰壁纸（雾散后的终态）
      bgDream: null, // 进入瞬间用的重糊层（对焦用）
      wall: null, // 原始壁纸，给水珠做透镜取样
      fog: null, // 白雾膜 + 水珠 + 星屑
      glyphs: [],
      rain: [],
      ripples: [],
      puffs: [],
      stars: [],
      puffSprite: null,
      state: "boot", // boot | live | entering | done
      t: 0,
      last: 0,
      raf: 0,
      enterAt: 0,
      enterPoint: { x: 0, y: 0 },
      sharpMix: 0,
      fogAlpha: 1,
      hintTimer: 0,
      lastTap: 0,
      lastTapX: 0,
      lastTapY: 0,
      aim: 1.4,
      lastShatter: -99,
      debug: typeof location !== "undefined" && /[?&]dbg\b/.test(location.search),
      fps: 0,
      dissolve: null, // { small, base, out, noise, w, h }
      destroyed: false,
    };

    const s = () => S.W / 390; // 以 390 逻辑宽为设计基准

    // ── 壁纸 ──────────────────────────────────────────────────────────────
    function coverDraw(c, img, cw, ch, overscan) {
      const ir = img.width / img.height;
      const cr = cw / ch;
      let dw, dh;
      if (ir > cr) {
        dh = ch * overscan;
        dw = dh * ir;
      } else {
        dw = cw * overscan;
        dh = dw / ir;
      }
      c.drawImage(img, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    }

    function buildWallpaper() {
      const pw = Math.round(S.W * S.DPR);
      const ph = Math.round(S.H * S.DPR);

      // 原图（不模糊）—— 水珠透镜从这里取样，也用作雾散后的清晰底
      const wall = makeCanvas(pw, ph);
      const wc = wall.getContext("2d");
      wc.imageSmoothingQuality = "high";
      coverDraw(wc, S.img, pw, ph, 1);
      S.wall = wall;

      const sharp = makeCanvas(pw, ph);
      const sctx = sharp.getContext("2d");
      sctx.imageSmoothingQuality = "high";
      // 「清晰」的一点点加成：轻微提对比 + 提饱和，花瓣的层次会立起来。
      // ctx.filter 老浏览器没有就跳过，不影响主流程。
      let lifted = false;
      try {
        if (typeof sctx.filter === "string" || "filter" in sctx) {
          sctx.filter = "saturate(1.06) contrast(1.05)";
          lifted = true;
        }
      } catch (e) {
        lifted = false;
      }
      sctx.drawImage(wall, 0, 0);
      if (lifted) sctx.filter = "none";
      paintPhotoFinish(sctx, pw, ph);
      S.bgSharp = sharp;

      const soft = makeCanvas(pw, ph);
      const c = soft.getContext("2d");
      c.imageSmoothingQuality = "high";
      const blurPx = Math.max(0.5, cfg.glassBlur * S.DPR);
      if (typeof c.filter === "string" || "filter" in c) {
        c.save();
        c.translate(pw / 2, ph / 2);
        c.scale(1.12, 1.12);
        c.filter = "blur(" + blurPx + "px)";
        c.drawImage(wall, -pw / 2, -ph / 2, pw, ph);
        c.filter = "none";
        c.restore();
      } else {
        // 老浏览器没有 ctx.filter：用降采样再放大近似高斯
        const k = 10;
        const tiny = makeCanvas(pw / k, ph / k);
        const tc = tiny.getContext("2d");
        tc.imageSmoothingQuality = "high";
        tc.drawImage(wall, 0, 0, tiny.width, tiny.height);
        c.drawImage(tiny, 0, 0, pw, ph);
      }
      paintPhotoFinish(c, pw, ph);
      S.bgSoft = soft;
    }

    /** 照片感收尾：暗角 + 一点点压边，让画面别太"平"。
     *  壁纸本身已经很干净，暗角必须很淡，否则整张照片会显脏、显糊。 */
    function paintPhotoFinish(c, pw, ph) {
      const vig = c.createRadialGradient(
        pw * 0.5,
        ph * 0.42,
        Math.min(pw, ph) * 0.2,
        pw * 0.5,
        ph * 0.5,
        Math.max(pw, ph) * 0.8
      );
      vig.addColorStop(0, "rgba(70,30,40,0)");
      vig.addColorStop(0.62, "rgba(70,30,40,0.02)");
      vig.addColorStop(1, "rgba(58,22,34,0.10)");
      c.fillStyle = vig;
      c.fillRect(0, 0, pw, ph);
    }

    // ── 雾膜 / 水珠 / 星屑（一次性烘好） ──────────────────────────────────
    function buildFog() {
      const pw = Math.round(S.W * S.DPR);
      const ph = Math.round(S.H * S.DPR);
      const fog = makeCanvas(pw, ph);
      const c = fog.getContext("2d");
      const w = cfg.warm; // 0 冷 ↔ 1 暖
      const tint = [
        Math.round(lerp(236, 255, w)),
        Math.round(lerp(244, 244, w)),
        Math.round(lerp(250, 243, w)),
      ];

      const film = clamp(cfg.fog, 0, 1);
      if (film > 0) {
        // 上部薄、下部厚：像冷凝水往低处积（但整体压得很淡，花瓣要看得见）
        const g = c.createLinearGradient(0, 0, 0, ph);
        g.addColorStop(0, "rgba(" + tint.join(",") + "," + 0.34 * film + ")");
        g.addColorStop(0.4, "rgba(" + tint.join(",") + "," + 0.16 * film + ")");
        g.addColorStop(0.72, "rgba(" + tint.join(",") + "," + 0.24 * film + ")");
        g.addColorStop(1, "rgba(" + tint.join(",") + "," + 0.52 * film + ")");
        c.fillStyle = g;
        c.fillRect(0, 0, pw, ph);

        // 边上更厚（玻璃四角更容易起雾）
        const edge = c.createRadialGradient(
          pw / 2,
          ph / 2,
          Math.min(pw, ph) * 0.3,
          pw / 2,
          ph / 2,
          Math.max(pw, ph) * 0.62
        );
        edge.addColorStop(0, "rgba(" + tint.join(",") + ",0)");
        edge.addColorStop(1, "rgba(" + tint.join(",") + "," + 0.5 * film + ")");
        c.fillStyle = edge;
        c.fillRect(0, 0, pw, ph);

        // 中间开一块「擦干净」的窗：玻璃只有边角起雾，正对光源那块是透的。
        // 这是「清晰」的关键 —— 花瓣和字的所在区域不能被白膜糊住。
        const clear = c.createRadialGradient(
          pw * 0.5,
          ph * 0.42,
          Math.min(pw, ph) * 0.06,
          pw * 0.5,
          ph * 0.44,
          Math.max(pw, ph) * 0.58
        );
        clear.addColorStop(0, "rgba(0,0,0," + 0.92 + ")");
        clear.addColorStop(0.45, "rgba(0,0,0," + 0.68 + ")");
        clear.addColorStop(0.72, "rgba(0,0,0," + 0.28 + ")");
        clear.addColorStop(1, "rgba(0,0,0,0)");
        c.save();
        c.globalCompositeOperation = "destination-out";
        c.fillStyle = clear;
        c.fillRect(0, 0, pw, ph);
        c.restore();
      }

      // 细雾颗粒：让白膜「有颗粒」而不是死白。壁纸自带噪点，这里只补一点点。
      const grains = Math.round(620 * s() * s());
      for (let i = 0; i < grains; i++) {
        const x = Math.random() * pw;
        const y = Math.random() * ph;
        const r = rnd(0.4, 1.7) * S.DPR;
        c.fillStyle = "rgba(255,255,255," + rnd(0.012, 0.05).toFixed(3) + ")";
        c.beginPath();
        c.arc(x, y, r, 0, Math.PI * 2);
        c.fill();
      }

      // 冷凝水流痕：竖向几道很淡的湿痕
      for (let i = 0; i < 5; i++) {
        const x = rnd(0.06, 0.94) * pw;
        const top = rnd(0, 0.5) * ph;
        const len = rnd(0.2, 0.55) * ph;
        const gr = c.createLinearGradient(0, top, 0, top + len);
        gr.addColorStop(0, "rgba(255,255,255,0)");
        gr.addColorStop(0.4, "rgba(255,255,255," + rnd(0.03, 0.07).toFixed(3) + ")");
        gr.addColorStop(1, "rgba(255,255,255,0)");
        c.strokeStyle = gr;
        c.lineWidth = rnd(1.2, 3.4) * S.DPR;
        c.lineCap = "round";
        c.beginPath();
        c.moveTo(x, top);
        c.bezierCurveTo(x + rnd(-6, 6), top + len * 0.4, x + rnd(-6, 6), top + len * 0.7, x, top + len);
        c.stroke();
      }

      // 玻璃斜反光：一道很淡的高光带，玻璃才有"面"
      const sh = c.createLinearGradient(pw * 0.05, 0, pw * 0.95, ph);
      sh.addColorStop(0, "rgba(255,255,255,0)");
      sh.addColorStop(0.38, "rgba(255,255,255,0.015)");
      sh.addColorStop(0.5, "rgba(255,255,255,0.05)");
      sh.addColorStop(0.62, "rgba(255,255,255,0.015)");
      sh.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = sh;
      c.fillRect(0, 0, pw, ph);

      // 水珠：透镜取样 + 高光 + 内影。小的多、大的少，大小差拉大才像水。
      // ⚠️ 这张壁纸本来就带一层真玻璃上的水珠，所以这里只补少量、
      //    免得满屏"肥皂泡"，也免得盖住花瓣。
      const beads = Math.round(rnd(16, 22) * clamp(s(), 0.8, 1.35));
      for (let i = 0; i < beads; i++) {
        const big = Math.random() < 0.16;
        const r = (big ? rnd(4.4, 8.2) : rnd(1.0, 3.4)) * clamp(s(), 0.85, 1.25) * S.DPR;
        const x = rnd(0.03, 0.97) * pw;
        const y = rnd(0.04, 0.96) * ph;
        paintBead(c, x, y, r);
      }

      // 星屑：四角星 + 十字光晕，烘成一张精灵图，每帧只做缩放/旋转。
      // 壁纸里已经有银色小星星，这里只做"很淡的光点"，不能抢戏。
      S.starSprite = makeStarSprite(128);
      S.stars.length = 0;
      const starCount = 5;
      for (let i = 0; i < starCount; i++) {
        S.stars.push({
          x: rnd(0.07, 0.93) * S.W,
          y: rnd(0.08, 0.92) * S.H,
          r: rnd(2.6, 6.2) * s(),
          rot: rnd(-0.5, 0.5),
          phase: Math.random() * Math.PI * 2,
          speed: rnd(0.45, 1.05),
        });
      }

      S.fog = fog;
    }

    /** 四角星精灵：中心亮星体 + 两道细长十字光 */
    function makeStarSprite(size) {
      const c = makeCanvas(size, size);
      const g = c.getContext("2d");
      const half = size / 2;
      // 外层柔光
      const glow = g.createRadialGradient(half, half, 0, half, half, half);
      glow.addColorStop(0, "rgba(255,255,255,0.55)");
      glow.addColorStop(0.35, "rgba(255,255,255,0.16)");
      glow.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = glow;
      g.fillRect(0, 0, size, size);
      // 十字光
      g.strokeStyle = "rgba(255,255,255,0.42)";
      g.lineWidth = size * 0.012;
      g.beginPath();
      g.moveTo(half, size * 0.12);
      g.lineTo(half, size * 0.88);
      g.moveTo(size * 0.12, half);
      g.lineTo(size * 0.88, half);
      g.stroke();
      // 星体
      const r = size * 0.26;
      g.fillStyle = "rgba(255,255,255,0.97)";
      g.beginPath();
      g.moveTo(half, half - r);
      g.quadraticCurveTo(half, half, half + r, half);
      g.quadraticCurveTo(half, half, half, half + r);
      g.quadraticCurveTo(half, half, half - r, half);
      g.quadraticCurveTo(half, half, half, half - r);
      g.closePath();
      g.fill();
      return c;
    }

    function paintBead(c, x, y, r) {
      const rx = r;
      const ry = r * 1.06;
      c.save();
      c.beginPath();
      c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      c.clip();
      // 透镜：珠子底下的画面被放大一点 → 真的像水
      const sc = 1.18;
      const sw = S.wall.width;
      const sh2 = S.wall.height;
      const sx = clamp(x - rx * sc, 0, sw - 1);
      const sy = clamp(y - ry * sc, 0, sh2 - 1);
      c.drawImage(
        S.wall,
        sx,
        sy,
        Math.min(rx * 2 * sc, sw - sx),
        Math.min(ry * 2 * sc, sh2 - sy),
        x - rx,
        y - ry,
        rx * 2,
        ry * 2
      );
      // 厚度：右上偏暗、左下偏亮
      const ig = c.createRadialGradient(x - rx * 0.4, y - ry * 0.45, 0, x, y, Math.max(rx, ry) * 1.15);
      ig.addColorStop(0, "rgba(255,255,255,0.22)");
      ig.addColorStop(0.55, "rgba(255,255,255,0.04)");
      ig.addColorStop(0.85, "rgba(120,65,80,0.10)");
      ig.addColorStop(1, "rgba(96,48,62,0.28)");
      c.fillStyle = ig;
      c.fillRect(x - rx, y - ry, rx * 2, ry * 2);
      c.restore();

      // 边缘：只画上左亮 + 下右暗两段弧，不是整圈亮环（整圈就会变成泡泡）
      c.lineCap = "round";
      c.lineWidth = Math.max(0.6, r * 0.1);
      c.strokeStyle = "rgba(255,255,255," + rnd(0.5, 0.78).toFixed(3) + ")";
      c.beginPath();
      c.arc(x, y, r * 0.95, Math.PI * 1.02, Math.PI * 1.68);
      c.stroke();
      c.strokeStyle = "rgba(96,48,62," + rnd(0.12, 0.22).toFixed(3) + ")";
      c.beginPath();
      c.arc(x, y, r * 0.93, Math.PI * 0.06, Math.PI * 0.72);
      c.stroke();

      // 高光点
      if (r > 1.6) {
        c.fillStyle = "rgba(255,255,255,0.92)";
        c.beginPath();
        c.ellipse(x - rx * 0.34, y - ry * 0.42, Math.max(0.5, r * 0.2), Math.max(0.4, r * 0.14), -0.5, 0, Math.PI * 2);
        c.fill();
      }
    }

    // ── 文字排版（逐字成粒子，为"打散"做准备） ───────────────────────────
    function layoutText() {
      S.glyphs.length = 0;
      const lines = cfg.lines && cfg.lines.length ? cfg.lines : DEFAULTS.lines;
      const scale = s() * cfg.textSize;
      const spec = [
        { size: 11.5 * scale, track: 5.6 * scale * cfg.tracking, alpha: 0.82, y: 0.3 },
        { size: 25 * scale, track: 1.6 * scale * cfg.tracking, alpha: 1.0, y: 0 },
        { size: 13 * scale, track: 2.8 * scale * cfg.tracking, alpha: 0.92, y: 0 },
      ];

      ctx.save();
      const blockTop = S.H * 0.3;
      let boxX0 = Infinity;
      let boxX1 = -Infinity;
      let y = blockTop;
      lines.forEach((text, li) => {
        const sp = spec[Math.min(li, spec.length - 1)];
        if (li === 0) {
          y = blockTop;
        } else if (li === 1) {
          y = blockTop + 44 * scale;
        } else {
          y = blockTop + 44 * scale + 40 * scale;
        }
        const font = "400 " + sp.size + "px " + FONT_STACK;
        ctx.font = font;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";

        const chars = Array.from(text);
        let widths = chars.map((ch) => ctx.measureText(ch).width);
        let fs = sp.size;
        const maxW = S.W * 0.86;
        const measureTotal = () =>
          widths.reduce((a, b) => a + b, 0) + sp.track * Math.max(0, chars.length - 1);
        let total = measureTotal();
        // 放不下就压字号，压完必须重新量一遍，否则字宽和位置会错开（会整体偏右）
        if (total > maxW) {
          const k = maxW / total;
          fs = sp.size * k;
          ctx.font = "400 " + fs + "px " + FONT_STACK;
          widths = chars.map((ch) => ctx.measureText(ch).width);
          total = measureTotal();
        }
        let x = (S.W - total) / 2;
        if (x < boxX0) boxX0 = x;
        if (x + total > boxX1) boxX1 = x + total;
        chars.forEach((ch, i) => {
          if (ch.trim()) {
            S.glyphs.push({
              ch: ch,
              x: x + widths[i] / 2,
              y: y,
              hx: x + widths[i] / 2,
              hy: y,
              size: fs,
              alpha: sp.alpha,
              /** 之后每秒掉多少不透明度（进雾散时会被调到很快，字就"化进雾里"） */
              decay: 0.34,
              /** 第几行（0 品牌小字 / 1 主句 / 2 副句）：主句要少挨打 */
              line: li,
              rot: 0,
              vx: 0,
              vy: 0,
              spin: 0,
              loose: 0, // 0 = 完好，1 = 已完全散开
              age: 0,
              seed: Math.random() * 100,
              sc: 1,
            });
          }
          x += widths[i] + sp.track;
        });
      });
      ctx.restore();

      // 文字块的包围盒：给「字后面的那层薄墨」定位用
      if (boxX1 > boxX0) {
        const lineH = 46 * scale;
        S.textBox = {
          x0: boxX0,
          x1: boxX1,
          y0: blockTop - lineH * 0.62,
          y1: blockTop + 84 * scale + lineH * 0.42,
        };
      } else {
        S.textBox = null;
      }
    }

    /** 字底下的那层极淡的暖墨：白色字压在浅粉花瓣上全靠它才立得住。
     *  形状是椭圆径向渐变，边缘完全化开，不会被看出是"一块底色"。 */
    function drawTextScrim(p) {
      const b = S.textBox;
      if (!b) return;
      const cx = (b.x0 + b.x1) / 2;
      const cy = (b.y0 + b.y1) / 2;
      const r = Math.max(90 * s(), (b.x1 - b.x0) * 0.54);
      const ry = Math.max(56 * s(), (b.y1 - b.y0) * 0.78);
      const k = (1 - smoothstep(0.1, 0.7, p)) * clamp(cfg.scrim, 0, 1);
      if (k <= 0.004) return;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / r);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      g.addColorStop(0, "rgba(96,38,56," + (0.3 * k).toFixed(3) + ")");
      g.addColorStop(0.42, "rgba(96,38,56," + (0.22 * k).toFixed(3) + ")");
      g.addColorStop(0.72, "rgba(96,38,56," + (0.09 * k).toFixed(3) + ")");
      g.addColorStop(1, "rgba(96,38,56,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // ── 雨 ────────────────────────────────────────────────────────────────
    function rainCount() {
      if (reduceMotion) return 0;
      return Math.round(clamp(16 * cfg.rain, 0, 46));
    }

    function spawnDrop(fresh) {
      const speed = rnd(250, 430) * clamp(s(), 0.85, 1.3);
      return {
        x: rnd(-0.1, 1.1) * S.W,
        y: fresh ? rnd(-0.3, 0) * S.H : rnd(-0.2, 0) * S.H,
        vx: speed * 0.17,
        vy: speed,
        len: rnd(30, 86) * clamp(s(), 0.85, 1.4),
        a: rnd(0.1, 0.22),
        lw: rnd(0.7, 1.15),
        /** true = 这颗是被"瞄准某个字"生成出来的，限流时不能裁掉 */
        aimed: false,
      };
    }

    function resetRain() {
      S.rain.length = 0;
      const n = rainCount();
      for (let i = 0; i < n; i++) {
        const d = spawnDrop(true);
        d.y = rnd(-0.2, 1) * S.H;
        S.rain.push(d);
      }
    }

    function spawnRipple(x, y, power) {
      S.ripples.push({
        x: x,
        y: y,
        r: 2 * s(),
        vr: rnd(34, 58) * clamp(power, 0.5, 2),
        a: 0.34 * clamp(power, 0.4, 1.4),
        lw: 1.1 * s(),
      });
    }

    function spawnPuff(x, y, r, power) {
      S.puffs.push({
        x: x,
        y: y,
        r: r,
        vr: rnd(26, 60) * s() * clamp(power, 0.5, 1.6),
        a: rnd(0.16, 0.34) * clamp(power, 0.5, 1.4),
      });
    }

    // ── 打散：雨路过 / 手点 ───────────────────────────────────────────────
    function loosen(g, px, py, power, biasDown) {
      if (g.loose >= 0.999) return;
      const dx = g.x - px;
      const dy = g.y - py;
      const d = Math.hypot(dx, dy) || 1;
      const nx = dx / d;
      const ny = dy / d;
      g.loose = 1;
      g.age = 0;
      const kick = rnd(90, 210) * power * clamp(s(), 0.85, 1.5);
      g.vx = nx * kick + rnd(-26, 26) * s();
      g.vy = ny * kick * 0.55 - rnd(20, 90) * s() + (biasDown ? rnd(40, 90) : 0);
      g.spin = rnd(-2.6, 2.6);
      g.sc = 1;
    }

    /** 打散的余波：附近还完好的字被挤歪一点 —— 这就是「字句松散」 */
    function softenNear(px, py, radius, amount) {
      for (const g of S.glyphs) {
        if (g.loose >= 0.999) continue;
        const dx = g.x - px;
        const dy = g.y - py;
        const d = Math.hypot(dx, dy);
        if (d > radius || d < 0.001) continue;
        const f = (1 - d / radius) * amount;
        g.x += (dx / d) * f * rnd(0.6, 1.4);
        g.y += (dy / d) * f * 0.45 + rnd(-0.6, 0.9) * f;
        g.rot += rnd(-0.05, 0.05) * f * 0.5;
        g.alpha = Math.max(0.45, g.alpha - 0.012 * f);
      }
    }

    /** 让某颗雨滴瞄准一个字落下去：不然雨打散字永远只是"碰巧"。
     *  ⚠️ 这里必须新生成一颗并标 aimed —— 早先的写法是从 S.rain 里挑一颗，
     *  挑不到就 push；而主循环里的 `while (S.rain.length > want) pop()` 会把
     *  刚 push 到末尾的这颗立刻弹掉，于是"瞄准"从来没生效，字几乎打不散。 */
    function aimDrop() {
      const cands = S.glyphs.filter((g) => g.loose < 0.999);
      if (!cands.length) return;
      // 主句是画面的主角，尽量让它完整：多数瞄准落在小字/副句上。
      // 主句也会挨打，但概率低 —— 这样停留几分钟也不会出现"整句被吃掉"。
      const side = cands.filter((g) => g.line !== 1);
      const main = cands.filter((g) => g.line === 1);
      const pool = side.length > 0 && (main.length === 0 || Math.random() < 0.7) ? side : main;
      const g = pool[Math.floor(Math.random() * pool.length)];
      const d = spawnDrop(true);
      d.y = -rnd(40, 150);
      d.x = g.x + rnd(-5, 5) * s();
      d.wet = false;
      d.aimed = true;
      S.rain.push(d);
    }

    function shatterAt(px, py, radius, power, hard) {
      const r2 = radius * radius;
      let hit = 0;
      for (const g of S.glyphs) {
        if (g.loose >= 0.999) continue;
        const dx = g.x - px;
        const dy = g.y - py;
        if (dx * dx + dy * dy <= r2) {
          loosen(g, px, py, power, hard);
          hit++;
        }
      }
      spawnRipple(px, py, power * (hard ? 1.6 : 0.8));
      softenNear(px, py, radius * 1.5, hard ? 3.2 : 1.4);
      if (hard) {
        spawnPuff(px, py, 6 * s(), 1.3);
        spawnPuff(px, py, 10 * s(), 0.9);
      }
      return hit;
    }

    // ── 主循环 ────────────────────────────────────────────────────────────
    function frame(now) {
      if (S.destroyed) return;
      S.raf = requestAnimationFrame(frame);
      if (!S.last) S.last = now;
      const dtRaw = (now - S.last) / 1000;
      S.last = now;
      const dt = Math.min(0.05, Math.max(0.001, dtRaw));
      S.t += dt;
      S.fps = S.fps ? S.fps * 0.9 + (1 / dt) * 0.1 : 1 / dt;

      update(dt);
      render();
    }

    function update(dt) {
      const live = S.state === "live";
      const entering = S.state === "entering";

      // 星屑呼吸
      for (const st of S.stars) st.phase += dt * st.speed;

      // 雾散进度
      if (entering) {
        const p = clamp((S.t - S.enterAt) / 1.25, 0, 1);
        S.fogAlpha = 1 - smoothstep(0.05, 1, p);
        S.sharpMix = smoothstep(0.15, 0.95, p);
        if (p >= 1 && S.state !== "done") {
          S.state = "done";
          finishEnter();
        }
      }

      // 雨
      if (live && !reduceMotion) {
        const want = rainCount();
        while (S.rain.length < want) S.rain.push(spawnDrop(true));
        // 只裁掉"普通"雨滴：瞄准字的那几颗（aimed）要留着落完，
        // 否则它会在生成的下一帧就被弹掉，"雨打散字"永远看不到。
        while (S.rain.length > want) {
          const idx = S.rain.findIndex((q) => !q.aimed);
          if (idx < 0) break;
          S.rain.splice(idx, 1);
        }

        // 每隔几秒让一颗雨"瞄准"一个字：保证观众一定能看到字被雨打散，
        // 但间隔要够长 —— 开屏停留可能就几秒，字不能一上来就被打光。
        S.aim -= dt;
        if (S.aim <= 0) {
          S.aim = rnd(5, 8);
          aimDrop();
        }

        for (const d of S.rain) {
          d.x += d.vx * dt;
          d.y += d.vy * dt;
          // 路过文字：把字打散。瞄准的那颗随时算数，顺路碰上的要拉开间隔，
          // 否则十几颗雨滴会在头两秒把整句字吃光。
          if (!d.wet && d.y > 0 && (d.aimed || S.t - S.lastShatter > 2.2)) {
            const r2 = 300 * s() * s();
            for (const g of S.glyphs) {
              if (g.loose >= 0.999) continue;
              const dx = g.x - d.x;
              const dy = g.y - d.y;
              if (dx * dx + dy * dy < r2) {
                loosen(g, d.x, d.y, 0.85, true);
                softenNear(g.x, g.y, 46 * s(), 2.6);
                spawnPuff(g.x, g.y, g.size * 0.5, 0.7);
                d.wet = true;
                S.lastShatter = S.t;
                break;
              }
            }
          }
          if (Math.random() < dt * 0.5) spawnRipple(d.x, d.y, 0.45);
          if (d.y > S.H + 60) {
            if (d.aimed) {
              // 瞄准字的那颗落完就退场，下一轮再生成新的
              S.rain.splice(S.rain.indexOf(d), 1);
              continue;
            }
            Object.assign(d, spawnDrop(false));
            d.wet = false;
          }
        }
      }

      // 碎字物理
      for (let i = S.glyphs.length - 1; i >= 0; i--) {
        const g = S.glyphs[i];
        if (!g.loose) continue;
        g.age += dt;
        g.vy += 250 * cfg.gravity * dt;
        g.vx *= 1 - 0.9 * dt;
        g.vy *= 1 - 0.35 * dt;
        g.x += g.vx * dt;
        g.y += g.vy * dt;
        g.rot += g.spin * dt;
        g.alpha -= (g.decay + g.age * 0.07) * dt;
        g.sc += 0.28 * dt;
        if (g.alpha <= 0.015) S.glyphs.splice(i, 1);
      }

      // 涟漪
      for (let i = S.ripples.length - 1; i >= 0; i--) {
        const r = S.ripples[i];
        r.r += r.vr * dt;
        r.a -= 0.55 * dt;
        if (r.a <= 0.005) S.ripples.splice(i, 1);
      }

      // 雾团
      for (let i = S.puffs.length - 1; i >= 0; i--) {
        const p = S.puffs[i];
        p.r += p.vr * dt;
        p.a -= 0.62 * dt;
        if (p.a <= 0.005) S.puffs.splice(i, 1);
      }
    }

    function render() {
      const W = S.W;
      const H = S.H;
      const D = S.DPR;
      ctx.setTransform(D, 0, 0, D, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // 底：柔焦壁纸 →（进雾散时）由虚转实
      const kb = 1 + 0.012 * Math.min(1, S.t / 12); // 极慢的推镜，画面不"死"
      drawCovered(S.bgSoft, kb);
      if (S.bgDream && (S.state === "entering" || S.state === "done")) {
        // 进入瞬间糊一下再收干净：像镜头从虚焦拉到实焦
        const pe = clamp((S.t - S.enterAt) / 1.25, 0, 1);
        const bell = Math.sin(Math.PI * clamp(pe / 0.66, 0, 1));
        if (bell > 0.004) {
          ctx.globalAlpha = 0.55 * bell;
          drawCovered(S.bgDream, kb);
          ctx.globalAlpha = 1;
        }
      }
      if (S.sharpMix > 0.001) {
        ctx.globalAlpha = S.sharpMix;
        drawCovered(S.bgSharp, kb);
        ctx.globalAlpha = 1;
      }

      // 雾膜：先画（含星屑）→ 溶解时改写 alpha
      if (S.fogAlpha > 0.004) {
        if (S.state === "entering" || S.state === "done") {
          drawDissolvingFog();
        } else {
          ctx.globalAlpha = 1;
          drawCovered(S.fog, 1);
        }
      }

      // 进入时从落点推出去的那口白雾
      if (S.state === "entering" || S.state === "done") drawEnterVeil();

      drawTextScrim(
        S.state === "entering" || S.state === "done"
          ? clamp((S.t - S.enterAt) / 1.25, 0, 1)
          : 0
      );
      drawGlyphs();
      drawStars();
      drawRipples();
      drawPuffs();
      drawRain();
      if (S.debug) drawDebug();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    /** 临时的自检叠层：只在 ?dbg 时出现 */
    function drawDebug() {
      const lines = [
        "W/H " + S.W + "x" + S.H + "  dpr " + S.DPR,
        "css " + Math.round(canvas.getBoundingClientRect().width) + "  px " + canvas.width,
        "glyphs " + S.glyphs.length + "  main " + (S.glyphs[3] ? S.glyphs[3].size.toFixed(1) : "-"),
        "x " + (S.glyphs[0] ? Math.round(S.glyphs[0].x) : "-") + " .. " +
          (S.glyphs.length ? Math.round(S.glyphs[S.glyphs.length - 1].x) : "-"),
        "fps " + Math.round(S.fps || 0),
      ];
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.font = "11px monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillStyle = "rgba(0,0,0,.55)";
      ctx.fillRect(0, 0, 210, 6 + lines.length * 13);
      ctx.fillStyle = "#9f9";
      lines.forEach((t, i) => ctx.fillText(t, 5, 5 + i * 13));
      ctx.restore();
    }

    function drawCovered(src, k) {
      if (!src) return;
      const W = S.W;
      const H = S.H;
      const w = W * k;
      const h = H * k;
      ctx.drawImage(src, (W - w) / 2, (H - h) / 2, w, h);
    }

    function drawGlyphs() {
      if (!S.glyphs.length) return;
      const alphaBase = cfg.textAlpha;
      for (const g of S.glyphs) {
        const a = clamp(g.alpha * alphaBase, 0, 1);
        if (a <= 0.01) continue;
        ctx.save();
        ctx.translate(g.x, g.y);
        if (g.rot) ctx.rotate(g.rot);
        if (g.sc !== 1) ctx.scale(g.sc, g.sc);
        ctx.font = "400 " + g.size + "px " + FONT_STACK;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        // 第一遍：暖暗晕 —— 白色字压在浅粉花瓣上，没有这层就散了
        ctx.shadowColor = "rgba(104,44,62," + (0.62 * a).toFixed(3) + ")";
        ctx.shadowBlur = 10 * s();
        ctx.shadowOffsetY = 1.2 * s();
        ctx.fillStyle = "rgba(104,44,62," + (0.5 * a).toFixed(3) + ")";
        ctx.fillText(g.ch, 0, 0);
        // 第二遍：白字本体 + 一点点湿光。光晕要小，字才"清晰"而不是发糊
        ctx.shadowColor = "rgba(255,255,255," + (0.24 * a).toFixed(3) + ")";
        ctx.shadowBlur = (g.loose ? 14 : 5) * s();
        ctx.shadowOffsetY = 0;
        ctx.fillStyle = "rgba(255,255,255," + a.toFixed(3) + ")";
        ctx.fillText(g.ch, 0, 0);
        ctx.restore();
      }
    }

    /** 星屑：四角星精灵，呼吸 + 微旋；雾散时跟着一起退场 */
    function drawStars() {
      if (!S.stars.length || !S.starSprite) return;
      for (const st of S.stars) {
        const tw = 0.5 + 0.5 * Math.sin(st.phase);
        const fade = 0.25 + 0.75 * S.fogAlpha;
        const a = clamp((0.2 + 0.44 * tw) * fade, 0, 1);
        if (a <= 0.01) continue;
        const size = st.r * (2.0 + 0.55 * tw);
        ctx.save();
        ctx.globalAlpha = a;
        ctx.translate(st.x, st.y);
        ctx.rotate(st.rot + 0.16 * Math.sin(st.phase * 0.37));
        ctx.drawImage(S.starSprite, -size / 2, -size / 2, size, size);
        ctx.restore();
      }
    }

    function drawRipples() {
      for (const r of S.ripples) {
        ctx.strokeStyle = "rgba(255,255,255," + Math.max(0, r.a).toFixed(3) + ")";
        ctx.lineWidth = r.lw;
        ctx.beginPath();
        ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
        ctx.stroke();
        if (r.r > 6 * s()) {
          ctx.strokeStyle = "rgba(255,255,255," + Math.max(0, r.a * 0.45).toFixed(3) + ")";
          ctx.beginPath();
          ctx.arc(r.x, r.y, r.r * 0.62, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    function drawPuffs() {
      if (!S.puffs.length) return;
      for (const p of S.puffs) {
        const a = Math.max(0, p.a);
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, Math.max(1, p.r));
        g.addColorStop(0, "rgba(255,255,255," + (a * 0.9).toFixed(3) + ")");
        g.addColorStop(0.6, "rgba(255,250,250," + (a * 0.35).toFixed(3) + ")");
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(1, p.r), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function drawRain() {
      if (!S.rain.length) return;
      ctx.lineCap = "round";
      for (const d of S.rain) {
        const nx = d.vx / d.vy;
        const x2 = d.x - nx * d.len;
        const y2 = d.y - d.len;
        const gr = ctx.createLinearGradient(d.x, d.y, x2, y2);
        gr.addColorStop(0, "rgba(255,255,255," + (d.a * 1.9).toFixed(3) + ")");
        gr.addColorStop(0.35, "rgba(255,255,255," + (d.a * 0.7).toFixed(3) + ")");
        gr.addColorStop(1, "rgba(255,255,255,0)");
        ctx.strokeStyle = gr;
        ctx.lineWidth = d.lw;
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(d.x, d.y);
        ctx.stroke();
        // 雨首那颗小水珠
        ctx.fillStyle = "rgba(255,255,255," + (d.a * 2.1).toFixed(3) + ")";
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.lw * 1.05, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // ── 大雾散去 ──────────────────────────────────────────────────────────
    /** 进入那 1.25s 用的一层「重糊」：壁纸先糊一下再咔地清晰起来，
     *  视觉上就是镜头对焦 + 雾被抽走。只在进入时算一次，不进主循环。 */
    function buildDreamBlur() {
      const pw = Math.round(S.W * S.DPR);
      const ph = Math.round(S.H * S.DPR);
      const c = makeCanvas(pw, ph);
      const x = c.getContext("2d");
      x.imageSmoothingQuality = "high";
      const blurPx = Math.max(2, 7 * S.DPR);
      if ("filter" in x) {
        x.save();
        x.translate(pw / 2, ph / 2);
        x.scale(1.1, 1.1);
        x.filter = "blur(" + blurPx + "px)";
        x.drawImage(S.wall, -pw / 2, -ph / 2, pw, ph);
        x.filter = "none";
        x.restore();
      } else {
        const k = 16;
        const tiny = makeCanvas(pw / k, ph / k);
        const tc = tiny.getContext("2d");
        tc.imageSmoothingQuality = "high";
        tc.drawImage(S.wall, 0, 0, tiny.width, tiny.height);
        x.drawImage(tiny, 0, 0, pw, ph);
      }
      S.bgDream = c;
    }

    /** 低分辨率逐像素"侵蚀"，再放回全屏 → 廉价但看得出雾被啃掉的真溶解 */
    function buildDissolve() {
      const fw = Math.max(24, Math.round(S.W / 5));
      const fh = Math.max(40, Math.round(S.H / 5));
      const small = makeCanvas(fw, fh);
      const sc = small.getContext("2d");
      sc.imageSmoothingQuality = "high";
      if (S.fog) sc.drawImage(S.fog, 0, 0, fw, fh);
      const base = sc.getImageData(0, 0, fw, fh);
      const noise = new Float32Array(fw * fh);
      for (let y = 0; y < fh; y++) {
        for (let x = 0; x < fw; x++) {
          const n =
            fbm(x * 0.11, y * 0.11) * 0.65 +
            fbm(x * 0.34 + 13, y * 0.34 + 7) * 0.25 +
            fbm(x * 0.9 + 31, y * 0.9 + 17) * 0.1;
          noise[y * fw + x] = clamp((n - 0.18) / 0.64, 0, 1);
        }
      }
      S.dissolve = {
        small: small,
        sctx: sc,
        base: base,
        work: new ImageData(new Uint8ClampedArray(base.data), fw, fh),
        noise: noise,
        w: fw,
        h: fh,
      };
    }

    /** 落点往外推出去的那口白雾：快涨快散，给「雾散了」一个可见的主体 */
    function drawEnterVeil() {
      const p = clamp((S.t - S.enterAt) / 1.25, 0, 1);
      if (p >= 1) return;
      const t = Math.pow(p, 0.62);
      const maxR = Math.max(S.W, S.H) * 1.15;
      const r = lerp(18 * s(), maxR, t);
      const a = 0.3 * (1 - p) * (1 - p) * smoothstep(0, 0.12, p);
      if (a <= 0.004) return;
      const cx = S.enterPoint.x;
      const cy = S.enterPoint.y;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, r));
      g.addColorStop(0, "rgba(255,252,252," + (a * 0.9).toFixed(3) + ")");
      g.addColorStop(0.55, "rgba(255,248,249," + (a * 0.5).toFixed(3) + ")");
      g.addColorStop(1, "rgba(255,246,248,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1, r), 0, Math.PI * 2);
      ctx.fill();
    }

    function drawDissolvingFog() {
      const d = S.dissolve;
      if (!d) {
        ctx.globalAlpha = Math.max(0, S.fogAlpha);
        drawCovered(S.fog, 1);
        ctx.globalAlpha = 1;
        return;
      }
      const p = clamp((S.t - S.enterAt) / 1.25, 0, 1);
      const t = p * 1.34;
      const cx = (S.enterPoint.x / S.W) * d.w;
      const cy = (S.enterPoint.y / S.H) * d.h;
      const maxD = Math.hypot(d.w, d.h) * 0.9;
      const work = d.work.data;
      const src = d.base.data;
      const noise = d.noise;
      for (let y = 0; y < d.h; y++) {
        for (let x = 0; x < d.w; x++) {
          const i = y * d.w + x;
          const o = i * 4;
          // 从落点向外扩散：离落点越近越先散
          const dist = Math.hypot(x - cx, y - cy) / maxD;
          const bias = (1 - dist) * 0.62;
          const v = (noise[i] + bias - t) * 2.6;
          work[o] = src[o];
          work[o + 1] = src[o + 1];
          work[o + 2] = src[o + 2];
          work[o + 3] = v <= 0 ? 0 : v >= 1 ? src[o + 3] : src[o + 3] * v;
        }
      }
      d.sctx.putImageData(d.work, 0, 0);
      ctx.save();
      ctx.globalAlpha = clamp(1 - smoothstep(0.75, 1, p), 0, 1);
      const w = S.W;
      const h = S.H;
      if ("filter" in ctx) ctx.filter = "blur(" + (2.2 * s()).toFixed(2) + "px)";
      ctx.drawImage(d.small, 0, 0, w, h);
      if ("filter" in ctx) ctx.filter = "none";
      ctx.restore();
    }

    // ── 进入 ──────────────────────────────────────────────────────────────
    function enter(px, py) {
      if (S.state === "entering" || S.state === "done") return;
      S.state = "entering";
      S.enterAt = S.t;
      S.enterPoint.x = px == null ? S.W / 2 : px;
      S.enterPoint.y = py == null ? S.H / 2 : py;
      hint.style.opacity = "0";
      buildDissolve();
      buildDreamBlur();
      // 字先散：不是"炸飞"，是化进雾里 —— 所以推力小、淡出快。
      // 推力大的话字会铺满屏幕、还个个可读，看着像标题爆炸而不像雾。
      const cx = S.enterPoint.x;
      const cy = S.enterPoint.y;
      for (const g of S.glyphs) {
        if (g.loose >= 0.999) continue;
        loosen(g, cx, cy, 0.62, true);
        g.decay = 2.1;
        g.sc = 0.96;
      }
      spawnRipple(cx, cy, 2.2);
      spawnRipple(cx, cy, 1.4);
      spawnPuff(cx, cy, 8 * s(), 1.5);
    }

    function finishEnter() {
      S.raf && cancelAnimationFrame(S.raf);
      S.raf = 0;
      try {
        onEnter();
      } catch (e) {
        /* 上层回调出问题也不能卡住开屏 */
      }
    }

    // ── 交互 ──────────────────────────────────────────────────────────────
    function localPoint(ev) {
      const r = canvas.getBoundingClientRect();
      const cw = r.width || 1;
      const chh = r.height || 1;
      return {
        x: ((ev.clientX - r.left) * S.W) / cw,
        y: ((ev.clientY - r.top) * S.H) / chh,
      };
    }

    function onPointerUp(ev) {
      if (S.state !== "live") return;
      const p = localPoint(ev);
      const now = performance.now();
      const isDouble =
        now - S.lastTap < 320 && Math.hypot(p.x - S.lastTapX, p.y - S.lastTapY) < 56 * s();
      if (isDouble) {
        S.lastTap = 0;
        enter(p.x, p.y);
        return;
      }
      S.lastTap = now;
      S.lastTapX = p.x;
      S.lastTapY = p.y;
      shatterAt(p.x, p.y, 78 * s(), 1.25, true);
      if (navigator.vibrate) {
        try {
          navigator.vibrate(8);
        } catch (e) {
          /* 有些浏览器禁震动 */
        }
      }
      // 点一下就把提示永久收掉：用户已经会了
      hint.style.opacity = "0";
    }

    canvas.addEventListener("pointerup", onPointerUp);

    // ── 尺寸 ──────────────────────────────────────────────────────────────
    function measure() {
      // clientWidth/Height 是布局尺寸，不受外层 transform: scale 影响
      const cw = container.clientWidth;
      const chh = container.clientHeight;
      const r = cw && chh ? { width: cw, height: chh } : container.getBoundingClientRect();
      S.W = Math.max(120, Math.round(r.width || 390));
      S.H = Math.max(120, Math.round(r.height || 780));
      const dpr = window.devicePixelRatio || 1;
      S.DPR = clamp(dpr, 1, 2);
      canvas.width = Math.round(S.W * S.DPR);
      canvas.height = Math.round(S.H * S.DPR);
    }

    let resizeTimer = 0;
    function onResize() {
      if (S.state === "entering" || S.state === "done") return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        measure();
        buildWallpaper();
        buildFog();
        layoutText();
        resetRain();
      }, 160);
    }
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
    if (ro) ro.observe(container);
    else window.addEventListener("resize", onResize);

    // ── 启动 ──────────────────────────────────────────────────────────────
    function boot() {
      measure();
      buildWallpaper();
      buildFog();
      layoutText();
      resetRain();
      try {
        const rect = container.getBoundingClientRect();
        container.setAttribute(
          "data-dbg",
          JSON.stringify({
            rect: [Math.round(rect.width), Math.round(rect.height)],
            W: S.W,
            H: S.H,
            dpr: S.DPR,
            canvasCss: canvas.getBoundingClientRect().width,
            canvasPx: canvas.width,
            glyphs: S.glyphs.length,
            mainSize: Math.round(S.glyphs.length ? S.glyphs[3].size * 10 : 0) / 10,
            xs: S.glyphs.slice(0, 3).map((g) => Math.round(g.x)),
            xend: Math.round(S.glyphs[S.glyphs.length - 1].x),
          })
        );
      } catch (e) {
        /* 调试信息失败不影响播放 */
      }
      S.state = "live";
      S.last = 0;
      S.raf = requestAnimationFrame(frame);
      setTimeout(() => {
        if (S.state === "live") hint.style.opacity = "1";
      }, 1400);
      setTimeout(() => {
        if (S.state === "live") hint.style.opacity = "0.55";
      }, 8000);
    }

    function destroy() {
      S.destroyed = true;
      if (S.raf) cancelAnimationFrame(S.raf);
      S.raf = 0;
      canvas.removeEventListener("pointerup", onPointerUp);
      if (ro) ro.disconnect();
      else window.removeEventListener("resize", onResize);
      clearTimeout(resizeTimer);
      try {
        container.removeChild(canvas);
      } catch (e) {
        /* 已经不在树上了 */
      }
      try {
        container.removeChild(hint);
      } catch (e) {
        /* 同上 */
      }
    }

    /** 调参面板用：改完立刻重建需要的层。
     *  ⚠️ 必须叫 applyCfg —— 早先这里也叫 update，函数声明提升让主循环里的
     *  update(dt) 全指向了它，物理等于没跑（雨不动、字不散、雾珠每帧重随机）。 */
    function applyCfg(patch) {
      Object.assign(cfg, patch || {});
      if (S.state === "entering" || S.state === "done") return;
      buildWallpaper();
      buildFog();
      layoutText();
    }

    function loadImage(url) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("background load failed"));
        img.crossOrigin = "anonymous";
        img.src = url;
      });
    }

    let disposed = false;
    loadImage(cfg.bgUrl || (opts.bgUrl as string))
      .then((img) => {
        if (disposed) return;
        S.img = img;
        boot();
      })
      .catch((err) => {
        console.warn("[splash] wallpaper load failed:", err);
        // 壁纸挂了也别白屏：铺一层雾粉底色继续播
        const c = makeCanvas(8, 8);
        const cc = c.getContext("2d");
        const g = cc.createLinearGradient(0, 0, 8, 8);
        g.addColorStop(0, "#f6d9df");
        g.addColorStop(0.5, "#e9c9d2");
        g.addColorStop(1, "#d9b6c4");
        cc.fillStyle = g;
        cc.fillRect(0, 0, 8, 8);
        S.img = c;
        boot();
      });

    return {
      enter: () => enter(S.W / 2, S.H / 2),
      update: applyCfg,
      destroy: destroy,
      config: cfg,
      /** 仅供预览页自检：把动画快进到第 seconds 秒。
       *  无头浏览器的 --virtual-time-budget 只快进 timer、几乎不驱动 rAF，
       *  所以截图验证必须靠这个确定性的步进，不能靠等。 */
      _seek: (seconds) => {
        const step = 1 / 60;
        const total = Math.min(180, Math.max(0, Number(seconds) || 0));
        const n = Math.round(total / step);
        for (let i = 0; i < n; i++) {
          if (S.state === "done") break;
          S.t += step;
          update(step);
        }
        render();
      },
      _state: S,
      _dispose: () => {
        disposed = true;
        destroy();
      },
    };
  }
/** 默认参数。线上组件直接用这一套；预览页可以覆盖。 */
export const FOG_SPLASH_DEFAULTS: FogSplashConfig = DEFAULTS;
