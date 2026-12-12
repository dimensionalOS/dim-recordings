// imported first by main.tsx, so every module after it already sees the stubbed fetch and WebSocket
import { installStubs } from "./stubs.ts"
installStubs()
