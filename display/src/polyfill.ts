// Solana 라이브러리가 브라우저에서도 전역 Buffer를 찾는다. 다른 모듈보다 먼저 불러야 한다.
import { Buffer } from "buffer";

const scope = globalThis as { Buffer?: typeof Buffer };
scope.Buffer ??= Buffer;
