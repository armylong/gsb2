/** 不可变有理数，全部用 BigInt 存储，避免课堂上的整数矩阵出现浮点误差 */
export class Fraction {
  static readonly ZERO = new Fraction(0n, 1n)
  static readonly ONE = new Fraction(1n, 1n)

  readonly num: bigint
  readonly den: bigint

  constructor(num: bigint, den: bigint = 1n) {
    if (den === 0n) throw new Error('分母不能为 0')
    if (den < 0n) {
      num = -num
      den = -den
    }
    const g = bigGcd(num < 0n ? -num : num, den)
    this.num = num / g
    this.den = den / g
  }

  add(other: Fraction): Fraction {
    return new Fraction(this.num * other.den + other.num * this.den, this.den * other.den)
  }

  sub(other: Fraction): Fraction {
    return new Fraction(this.num * other.den - other.num * this.den, this.den * other.den)
  }

  mul(other: Fraction): Fraction {
    return new Fraction(this.num * other.num, this.den * other.den)
  }

  div(other: Fraction): Fraction {
    return new Fraction(this.num * other.den, this.den * other.num)
  }

  neg(): Fraction {
    return new Fraction(-this.num, this.den)
  }

  isZero(): boolean {
    return this.num === 0n
  }

  equals(other: Fraction): boolean {
    return this.num === other.num && this.den === other.den
  }

  toNumber(): number {
    return Number(this.num) / Number(this.den)
  }

  toString(): string {
    return this.den === 1n ? `${this.num}` : `${this.num}/${this.den}`
  }
}

export function bigGcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) {
    const t = x % y
    x = y
    y = t
  }
  return x || 1n
}

/** 行最简形（Gauss-Jordan），返回主元列下标 */
export function rref(matrix: Fraction[][]): { pivotCols: number[] } {
  const rows = matrix.length
  if (rows === 0) return { pivotCols: [] }
  const cols = matrix[0].length
  const pivotCols: number[] = []
  let lead = 0

  for (let r = 0; r < rows && lead < cols; r++) {
    let pivot = r
    while (pivot < rows && matrix[pivot][lead].isZero()) pivot++
    if (pivot === rows) {
      lead++
      r--
      continue
    }
    ;[matrix[r], matrix[pivot]] = [matrix[pivot], matrix[r]]
    const divisor = matrix[r][lead]
    for (let c = 0; c < cols; c++) matrix[r][c] = matrix[r][c].div(divisor)
    for (let i = 0; i < rows; i++) {
      if (i === r) continue
      const factor = matrix[i][lead]
      if (factor.isZero()) continue
      for (let c = 0; c < cols; c++) {
        matrix[i][c] = matrix[i][c].sub(factor.mul(matrix[r][c]))
      }
    }
    pivotCols.push(lead)
    lead++
  }
  return { pivotCols }
}

/** 把有理向量化为互质整数向量，并让首个非零分量为正 */
export function toPrimitiveInteger(vec: Fraction[]): bigint[] {
  const denLcm = vec.reduce((acc, f) => (acc * f.den) / bigGcd(acc, f.den), 1n)
  const ints = vec.map((f) => f.num * (denLcm / f.den))
  const g = ints.reduce((acc, v) => bigGcd(acc, v < 0n ? -v : v), ints[0] ?? 1n) || 1n
  let result = ints.map((v) => v / g)
  const firstNonZero = result.find((v) => v !== 0n)
  if (firstNonZero !== undefined && firstNonZero < 0n) result = result.map((v) => -v)
  return result
}
