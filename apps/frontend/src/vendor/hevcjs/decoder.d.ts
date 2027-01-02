/** What Campfire uses of @hevcjs/core's decoder (see README.md). */
export interface HEVCFrame {
  y: Uint16Array<ArrayBuffer>;
  cb: Uint16Array<ArrayBuffer>;
  cr: Uint16Array<ArrayBuffer>;
  width: number;
  height: number;
  chromaWidth: number;
  chromaHeight: number;
  bitDepth: number;
}
export declare class HEVCDecoder {
  static create(options?: { wasmUrl?: string; wasmBinaryUrl?: string }): Promise<HEVCDecoder>;
  /** Complete NAL units with start codes. Throws when nothing in them could be decoded. */
  feed(data: Uint8Array): void;
  /** What's ready to show, in the order it's shown. */
  drain(): HEVCFrame[];
  flush(): HEVCFrame[];
  destroy(): void;
}
