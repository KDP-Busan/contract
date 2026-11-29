/**
 * 카메라 사진에서 "칸에 용기가 놓여 있는가"를 판단한다.
 *
 * 컵인지 그릇인지는 사진으로 가리지 않는다. 컵 칸과 그릇 칸이 따로 있으므로 어느 칸인지가 곧 품목이다.
 * 여기서는 칸마다 빈 상태의 밝기 무늬(기준)를 기억해 두고, 지금 사진이 기준과 얼마나 다른지만 본다.
 * 조명이 켜진 고정된 칸이라 이 정도로 충분하고, 최종 확인은 낙하 센서가 한다.
 */
import jpeg from "jpeg-js";

/** 사진 안에서 한 칸이 차지하는 영역. 0~1 비율. */
export interface Roi {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 카메라 한 대가 두 칸을 같이 찍는다고 보고 왼쪽 절반 = 0번 칸(컵), 오른쪽 절반 = 1번 칸(그릇). */
export const DEFAULT_ROIS: Roi[] = [
  { x: 0.05, y: 0.1, w: 0.4, h: 0.8 },
  { x: 0.55, y: 0.1, w: 0.4, h: 0.8 },
];

const GRID = 8;

export interface PresenceOptions {
  rois?: Roi[];
  /** 기준과의 평균 밝기 차이(0~255)가 이 값을 넘으면 용기가 있다고 본다. */
  threshold?: number;
  /** 빈 상태일 때 기준을 천천히 따라가게 하는 비율. 조명이 서서히 변하는 것을 흡수한다. */
  adapt?: number;
}

export interface PresenceReading {
  present: boolean;
  /** 기준과의 차이. 문턱값을 정할 때 본다. */
  diff: number;
}

export class PresenceDetector {
  readonly rois: Roi[];
  private readonly threshold: number;
  private readonly adapt: number;
  private baselines: (Float32Array | null)[];

  constructor(options: PresenceOptions = {}) {
    this.rois = options.rois ?? DEFAULT_ROIS;
    this.threshold = options.threshold ?? 14;
    this.adapt = options.adapt ?? 0.05;
    this.baselines = this.rois.map(() => null);
  }

  /** 지금 사진을 빈 상태 기준으로 삼는다. bay를 주면 그 칸만. */
  rebaseline(bay?: number) {
    this.baselines = this.baselines.map((b, i) => (bay === undefined || bay === i ? null : b));
  }

  /** JPEG 한 장을 넣으면 칸별 판단을 돌려준다. 기준이 없던 칸은 이 사진이 기준이 된다. */
  feed(jpegBytes: Uint8Array): PresenceReading[] {
    const image = jpeg.decode(jpegBytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 64 });
    return this.rois.map((roi, bay) => {
      const signature = gridLuminance(image, roi);
      const baseline = this.baselines[bay];
      if (!baseline) {
        this.baselines[bay] = signature;
        return { present: false, diff: 0 };
      }
      let diff = 0;
      for (let i = 0; i < signature.length; i++) diff += Math.abs(signature[i] - baseline[i]);
      diff /= signature.length;
      const present = diff > this.threshold;
      if (!present) {
        for (let i = 0; i < baseline.length; i++) baseline[i] += (signature[i] - baseline[i]) * this.adapt;
      }
      return { present, diff };
    });
  }
}

/** 영역을 8×8로 나눠 칸마다 평균 밝기를 구한다. */
function gridLuminance(image: { width: number; height: number; data: Uint8Array }, roi: Roi): Float32Array {
  const { width, height, data } = image;
  const x0 = Math.floor(roi.x * width);
  const y0 = Math.floor(roi.y * height);
  const w = Math.max(GRID, Math.floor(roi.w * width));
  const h = Math.max(GRID, Math.floor(roi.h * height));
  const sums = new Float32Array(GRID * GRID);
  const counts = new Uint32Array(GRID * GRID);
  // 속도를 위해 2픽셀씩 건너뛴다
  for (let y = 0; y < h; y += 2) {
    const py = Math.min(height - 1, y0 + y);
    const gy = Math.min(GRID - 1, Math.floor((y * GRID) / h));
    for (let x = 0; x < w; x += 2) {
      const px = Math.min(width - 1, x0 + x);
      const i = (py * width + px) * 4;
      const cell = gy * GRID + Math.min(GRID - 1, Math.floor((x * GRID) / w));
      sums[cell] += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      counts[cell] += 1;
    }
  }
  for (let i = 0; i < sums.length; i++) sums[i] /= Math.max(1, counts[i]);
  return sums;
}

/** "x,y,w,h;x,y,w,h" 형식의 환경 변수 값을 읽는다. */
export function parseRois(text: string | undefined): Roi[] | undefined {
  if (!text) return undefined;
  const rois = text.split(";").map((part) => {
    const [x, y, w, h] = part.split(",").map(Number);
    if (![x, y, w, h].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error(`칸 영역 형식 오류: ${part}`);
    return { x, y, w, h };
  });
  return rois;
}
