import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 64-bit average hash from 8×8 grayscale luminance (ffmpeg). */
export async function averageHash8x8FromPath(
  absPath: string,
  videoFilter: string,
): Promise<bigint | null> {
  try {
    const { stdout } = await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        absPath,
        "-vf",
        videoFilter,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "-an",
        "-",
      ],
      { encoding: "buffer", maxBuffer: 256 * 1024 },
    );
    if (!stdout || stdout.length < 64) return null;
    const buf = stdout.subarray(0, 64);
    let sum = 0;
    for (let i = 0; i < 64; i++) sum += buf[i]!;
    const mean = sum / 64;
    let bits = 0n;
    for (let i = 0; i < 64; i++) {
      if (buf[i]! > mean) bits |= 1n << BigInt(i);
    }
    return bits;
  } catch {
    return null;
  }
}

/** Full frame downscaled (composition fingerprint). */
export function vfFullFrame8x8(): string {
  return "scale=8:8,format=gray";
}

/** Center square crop (face-leaning region for portrait vs still comparison). */
export function vfCenterSquareCrop8x8(): string {
  return "crop=min(iw\\,ih):min(iw\\,ih):(iw-min(iw\\,ih))/2:(ih-min(iw\\,ih))/2,scale=8:8,format=gray";
}

export function hammingDistance64(a: bigint, b: bigint): number {
  const x = a ^ b;
  let n = 0;
  for (let i = 0; i < 64; i++) {
    if ((x >> BigInt(i)) & 1n) n += 1;
  }
  return n;
}
