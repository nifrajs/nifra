export const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export const DASH = 45

export const CR = 13

export const LF = 10

export const COLON = 58

export const PERCENT = 37

export const QUOTE = 34

export const BACKSLASH = 92

export const SLASH = 47

export const SEMICOLON = 59

const SPACE = 32

const TAB = 9

export function isBlank(code: number): boolean {
  return code === SPACE || code === TAB
}
