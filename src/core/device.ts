import {
  DIAGRAM,
  type AffineMatrix,
  type Point,
  applyMatrix,
  multiply,
  rotationAbout,
  scaleAbout,
  shearAbout,
  translation,
} from './geometry'

/** The "fictional device" distortion parameters shown in the UI. */
export interface DeviceModel {
  /** Offset in x, screen logical units. */
  offsetX: number
  /** Offset in y, screen logical units. */
  offsetY: number
  /** Uniform scale about the screen centre. 1 = no scale error. */
  scale: number
  /**
   * Tilt: shear of x as a function of y (x displacement per unit y). This is the
   * "skewed panel" error that a pure rotation cannot absorb.
   */
  shear: number
  /** Rotation the driver applies, degrees. Used by the "rotation only" drill. */
  rotationDeg: number
}

export const DEFAULT_DEVICE: DeviceModel = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  shear: 0,
  rotationDeg: 0,
}

/**
 * Matrix mapping a target (ideal) point to the raw coordinate the device reports
 * when that target is touched. Order: scale -> shear -> rotation -> offset.
 */
export function deviceMatrix(dev: DeviceModel, center: Point = DIAGRAM.center): AffineMatrix {
  const m = multiply(
    translation(dev.offsetX, dev.offsetY),
    multiply(
      rotationAbout(center, dev.rotationDeg),
      multiply(shearAbout(center, dev.shear), scaleAbout(center, dev.scale)),
    ),
  )
  return m
}

/** Raw reading produced by touching `target`. */
export function simulateReading(dev: DeviceModel, target: Point): Point {
  return applyMatrix(deviceMatrix(dev), target)
}

/** Return a human summary of which errors are present, in training language. */
export function describeDevice(dev: DeviceModel): string[] {
  const parts: string[] = []
  if (dev.offsetX !== 0 || dev.offsetY !== 0) parts.push('偏移')
  if (dev.scale !== 1) parts.push('缩放')
  if (dev.shear !== 0) parts.push('倾斜')
  if (dev.rotationDeg !== 0) parts.push('旋转')
  return parts.length > 0 ? parts : ['无偏差']
}
