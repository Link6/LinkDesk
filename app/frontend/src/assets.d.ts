declare module '*.css' {
  const source: string
  export default source
}
declare module '*.svg' {
  const url: string
  export default url
}
interface Navigator {
  keyboard?: { unlock(): void }
}
