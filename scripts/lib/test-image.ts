/**
 * 시험용 카메라 사진. 실제 카메라 대신 두 칸이 보이는 회색 사진을 만들고, 용기가 있는 칸에는 밝은 덩어리를 그린다.
 * 가상 기기(scripts/device-sim.ts)와 테스트가 같이 쓴다.
 */
import jpeg from "jpeg-js";

import { DEFAULT_ROIS, type Roi } from "./presence";

export function renderFrame(
  objects: boolean[],
  options: { width?: number; height?: number; rois?: Roi[]; brightness?: number; noise?: number } = {},
): Uint8Array {
  const { width = 320, height = 240, rois = DEFAULT_ROIS, brightness = 110, noise = 6 } = options;
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = Math.max(0, Math.min(255, brightness + (Math.random() - 0.5) * noise));
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  objects.forEach((present, bay) => {
    if (!present) return;
    const roi = rois[bay];
    // 칸 가운데에 용기 크기의 밝은 타원
    const cx = (roi.x + roi.w / 2) * width;
    const cy = (roi.y + roi.h / 2) * height;
    const rx = (roi.w * width) / 3;
    const ry = (roi.h * height) / 3;
    for (let y = Math.floor(cy - ry); y < cy + ry; y++) {
      for (let x = Math.floor(cx - rx); x < cx + rx; x++) {
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1) continue;
        const i = (y * width + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 235;
      }
    }
  });
  return jpeg.encode({ data, width, height }, 80).data;
}
