import type { BlocksIrConverter } from "@nexora/contracts";
import { blocksToIr } from "./toIr.js";
import { irToBlocks } from "./toBlocks.js";

export { blocksToIr } from "./toIr.js";
export { irToBlocks } from "./toBlocks.js";

/** Scratch 3 积木 ⇄ 统一 IR 转换器。 */
export const blocksIr: BlocksIrConverter = {
  toIr: blocksToIr,
  toBlocks: irToBlocks,
};
