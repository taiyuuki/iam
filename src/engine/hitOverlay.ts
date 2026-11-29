/**
 * 命中区叠加：把命中掩码画在面板上，绿色的是点击由面板接收的地方，其余的穿透。
 * 皮肤作者用它核对“哪里能点、哪里穿透”。按 Cmd/Ctrl+Shift+H 切换，由引擎处理按键。
 *
 * 画在一块盖住整个窗口的画布上，不响应鼠标，也不参与命中掩码的计算。
 */

export interface HitOverlay {
  /** 掩码或者窗口尺寸变了之后调。显示着的时候马上重画 */
  update(mask: Uint8Array, width: number, height: number, frames: DOMRect[]): void;
  /** 切换显示和隐藏，返回切换之后是不是显示着 */
  toggle(): boolean;
  readonly shown: boolean;
  dispose(): void;
}

/** 实体的颜色：半透明的绿 */
const SOLID: [number, number, number, number] = [60, 220, 120, 110];

export function createHitOverlay(host: HTMLElement): HitOverlay {
  let canvas: HTMLCanvasElement | null = null;
  let shown = false;
  let mask: Uint8Array = new Uint8Array(0);
  let width = 0;
  let height = 0;
  /** 永远实体的元素（搜索框、结果项）的矩形，画成黄框。一眼看得出它们有没有伸出绿色的部分 */
  let frames: DOMRect[] = [];

  const draw = (): void => {
    if (!canvas || width <= 0 || height <= 0) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    canvas.width = width;
    canvas.height = height;
    const image = context.createImageData(width, height);
    for (let index = 0; index < mask.length && index < width * height; index++) {
      if (!mask[index]) continue;
      image.data.set(SOLID, index * 4);
    }
    context.putImageData(image, 0, 0);
    context.lineWidth = 1;
    context.strokeStyle = "#ffd60a";
    for (const frame of frames) {
      if (frame.width <= 0 || frame.height <= 0) continue;
      context.strokeRect(Math.round(frame.left) + 0.5, Math.round(frame.top) + 0.5, Math.round(frame.width) - 1, Math.round(frame.height) - 1);
    }
  };

  return {
    update(next, nextWidth, nextHeight, nextFrames) {
      mask = next;
      width = nextWidth;
      height = nextHeight;
      frames = nextFrames;
      draw();
    },

    toggle() {
      shown = !shown;
      if (shown) {
        canvas = document.createElement("canvas");
        canvas.dataset.hitOverlay = "";
        // 盖住整个窗口；不响应鼠标；压在皮肤上面
        canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483646";
        host.append(canvas);
        draw();
      } else {
        canvas?.remove();
        canvas = null;
      }
      return shown;
    },

    get shown() {
      return shown;
    },

    dispose() {
      canvas?.remove();
      canvas = null;
      shown = false;
    },
  };
}
