"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import type {
  DiscoverResponse,
  IpHistoryRecord,
  LightsailAction,
  LightsailInstanceSummary,
} from "@/lib/lightsail/types"

const LAST_TARGET_KEY = "lightsail:last-target"
const IP_HISTORY_KEY = "lightsail:ip-history"
const MAX_HISTORY_RECORDS = 20
const POLL_INTERVAL_MS = 3000
const ROTATE_STEP_TIMEOUT_MS = 180_000
const ACTION_POLL_TIMEOUT_MS = 90_000

export type RotationPhase =
  | "idle"
  | "stopping"
  | "waiting_stop"
  | "starting"
  | "waiting_start"
  | "done"
  | "error"

export interface RotationResult {
  oldIp: string | null
  newIp: string
  changed: boolean
  durationMs: number
}

interface StoredTarget {
  region: string
  name: string
}

interface ApiErrorPayload {
  error?: string
  code?: string
}

function readStoredTarget(): StoredTarget | null {
  try {
    const raw = window.localStorage.getItem(LAST_TARGET_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredTarget>
    if (typeof parsed.region === "string" && typeof parsed.name === "string") {
      return { region: parsed.region, name: parsed.name }
    }
  } catch {
    // ignore storage parse error
  }
  return null
}

function writeStoredTarget(target: StoredTarget | null) {
  try {
    if (!target) {
      window.localStorage.removeItem(LAST_TARGET_KEY)
    } else {
      window.localStorage.setItem(LAST_TARGET_KEY, JSON.stringify(target))
    }
  } catch {
    // ignore storage write error
  }
}

function readIpHistory(): IpHistoryRecord[] {
  try {
    const raw = window.localStorage.getItem(IP_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as IpHistoryRecord[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeIpHistory(records: IpHistoryRecord[]) {
  try {
    window.localStorage.setItem(IP_HISTORY_KEY, JSON.stringify(records))
  } catch {
    // ignore storage write error
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export function useLightsailManager() {
  const [instance, setInstance] = useState<LightsailInstanceSummary | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [missingCredentials, setMissingCredentials] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [scanMeta, setScanMeta] = useState<{
    scannedRegions: number
    failedRegions: string[]
    durationMs: number
  } | null>(null)
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null)

  const [rotationPhase, setRotationPhase] = useState<RotationPhase>("idle")
  const [rotationElapsedMs, setRotationElapsedMs] = useState(0)
  const [rotationResult, setRotationResult] = useState<RotationResult | null>(null)
  const [activeAction, setActiveAction] = useState<LightsailAction | null>(null)
  const [ipHistory, setIpHistory] = useState<IpHistoryRecord[]>([])

  const abortRef = useRef<AbortController | null>(null)
  const elapsedTimerRef = useRef<number | null>(null)

  const clearElapsedTimer = useCallback(() => {
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current)
      elapsedTimerRef.current = null
    }
  }, [])

  const fetchInstance = useCallback(
    async (region: string, name: string, signal?: AbortSignal) => {
      const res = await fetch(
        `/api/lightsail/instance?region=${encodeURIComponent(region)}&name=${encodeURIComponent(name)}`,
        { cache: "no-store", signal }
      )
      const data = (await res.json()) as { instance?: LightsailInstanceSummary } & ApiErrorPayload

      if (!res.ok) {
        const err = new Error(data.error || "获取实例状态失败") as Error & {
          status?: number
          code?: string
        }
        err.status = res.status
        err.code = data.code
        throw err
      }

      if (!data.instance) {
        throw new Error("实例响应为空")
      }
      return data.instance
    },
    []
  )

  const sendAction = useCallback(
    async (
      region: string,
      instanceName: string,
      action: LightsailAction,
      signal?: AbortSignal
    ) => {
      const res = await fetch("/api/lightsail/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region, instanceName, action }),
        signal,
      })
      const data = (await res.json()) as ApiErrorPayload & { ok?: boolean }
      if (!res.ok) {
        const err = new Error(data.error || `执行 ${action} 操作失败`) as Error & {
          status?: number
          code?: string
        }
        err.status = res.status
        err.code = data.code
        throw err
      }
    },
    []
  )

  const discover = useCallback(async (clearCache = false) => {
    if (clearCache) {
      writeStoredTarget(null)
    }
    setIsLoading(true)
    setError(null)
    setMissingCredentials(false)

    try {
      const res = await fetch("/api/lightsail/discover", { cache: "no-store" })
      const data = (await res.json()) as DiscoverResponse & ApiErrorPayload

      if (!res.ok) {
        if (data.code === "MISSING_CREDENTIALS") {
          setMissingCredentials(true)
          setInstance(null)
          return
        }
        throw new Error(data.error || "扫描 Lightsail 区域失败")
      }

      setScanMeta({
        scannedRegions: data.scannedRegions,
        failedRegions: data.failedRegions,
        durationMs: data.durationMs,
      })
      setInstance(data.instance)
      setLastRefreshedAt(new Date().toISOString())

      if (data.instance) {
        writeStoredTarget({ region: data.instance.region, name: data.instance.name })
      } else {
        writeStoredTarget(null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "扫描失败")
    } finally {
      setIsLoading(false)
    }
  }, [])

  const initialLoad = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    setMissingCredentials(false)

    const cached = readStoredTarget()
    if (cached) {
      try {
        const found = await fetchInstance(cached.region, cached.name)
        setInstance(found)
        setLastRefreshedAt(new Date().toISOString())
        setIsLoading(false)
        return
      } catch (err) {
        const typed = err as Error & { status?: number; code?: string }
        if (typed.code === "MISSING_CREDENTIALS") {
          setMissingCredentials(true)
          setInstance(null)
          setIsLoading(false)
          return
        }
        // Cached target may have been deleted or moved; fall back to full discovery.
        writeStoredTarget(null)
      }
    }

    await discover(false)
  }, [discover, fetchInstance])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setIpHistory(readIpHistory())
      void initialLoad()
    })

    return () => {
      active = false
      abortRef.current?.abort()
      clearElapsedTimer()
    }
  }, [clearElapsedTimer, initialLoad])

  const refresh = useCallback(async () => {
    if (!instance) {
      await discover(false)
      return
    }
    setIsRefreshing(true)
    setError(null)
    try {
      const updated = await fetchInstance(instance.region, instance.name)
      setInstance(updated)
      setLastRefreshedAt(new Date().toISOString())
    } catch (err) {
      const typed = err as Error & { code?: string }
      if (typed.code === "MISSING_CREDENTIALS") {
        setMissingCredentials(true)
      } else {
        setError(typed.message || "刷新实例状态失败")
      }
    } finally {
      setIsRefreshing(false)
    }
  }, [discover, fetchInstance, instance])

  const pollUntil = useCallback(
    async (
      region: string,
      name: string,
      predicate: (inst: LightsailInstanceSummary) => boolean,
      timeoutMs: number,
      signal: AbortSignal
    ): Promise<LightsailInstanceSummary> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS, signal)
        const current = await fetchInstance(region, name, signal)
        setInstance(current)
        setLastRefreshedAt(new Date().toISOString())
        if (predicate(current)) {
          return current
        }
      }
      throw new Error("等待实例状态变更超时，请稍后点击刷新查看最新状态")
    },
    [fetchInstance]
  )

  const rotateIpv4 = useCallback(async () => {
    if (!instance) return

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const startedAt = Date.now()
    const oldIp = instance.publicIpAddress
    setError(null)
    setRotationResult(null)
    setRotationElapsedMs(0)

    clearElapsedTimer()
    elapsedTimerRef.current = window.setInterval(() => {
      setRotationElapsedMs(Date.now() - startedAt)
    }, 500)

    try {
      let current = instance

      if (current.state !== "stopped") {
        if (current.state !== "stopping") {
          setRotationPhase("stopping")
          await sendAction(current.region, current.name, "stop", controller.signal)
        }
        setRotationPhase("waiting_stop")
        current = await pollUntil(
          current.region,
          current.name,
          (inst) => inst.state === "stopped",
          ROTATE_STEP_TIMEOUT_MS,
          controller.signal
        )
      }

      setRotationPhase("starting")
      await sendAction(current.region, current.name, "start", controller.signal)

      setRotationPhase("waiting_start")
      current = await pollUntil(
        current.region,
        current.name,
        (inst) => inst.state === "running" && Boolean(inst.publicIpAddress),
        ROTATE_STEP_TIMEOUT_MS,
        controller.signal
      )

      const durationMs = Date.now() - startedAt
      const newIp = current.publicIpAddress ?? ""
      setRotationElapsedMs(durationMs)
      setRotationPhase("done")
      setRotationResult({
        oldIp,
        newIp,
        changed: Boolean(oldIp && newIp && oldIp !== newIp),
        durationMs,
      })

      if (newIp) {
        const entry: IpHistoryRecord = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: new Date().toISOString(),
          region: current.region,
          instanceName: current.name,
          oldIp,
          newIp,
          durationMs,
        }
        setIpHistory((prev) => {
          const next = [entry, ...prev].slice(0, MAX_HISTORY_RECORDS)
          writeIpHistory(next)
          return next
        })
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        return
      }
      setRotationPhase("error")
      setError(err instanceof Error ? err.message : "更换 IPv4 失败")
    } finally {
      clearElapsedTimer()
    }
  }, [clearElapsedTimer, instance, pollUntil, sendAction])

  const runPowerAction = useCallback(
    async (action: LightsailAction) => {
      if (!instance) return

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setError(null)
      setActiveAction(action)

      try {
        await sendAction(instance.region, instance.name, action, controller.signal)
        const immediate = await fetchInstance(
          instance.region,
          instance.name,
          controller.signal
        )
        setInstance(immediate)
        setLastRefreshedAt(new Date().toISOString())

        const targetState = action === "stop" ? "stopped" : "running"
        if (immediate.state !== targetState || (action === "start" && !immediate.publicIpAddress)) {
          await pollUntil(
            instance.region,
            instance.name,
            (inst) =>
              inst.state === targetState &&
              (targetState !== "running" || Boolean(inst.publicIpAddress)),
            ACTION_POLL_TIMEOUT_MS,
            controller.signal
          )
        }
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          return
        }
        setError(err instanceof Error ? err.message : "执行电源操作失败")
      } finally {
        setActiveAction(null)
      }
    },
    [fetchInstance, instance, pollUntil, sendAction]
  )

  const clearHistory = useCallback(() => {
    setIpHistory([])
    writeIpHistory([])
  }, [])

  const isRotating =
    rotationPhase === "stopping" ||
    rotationPhase === "waiting_stop" ||
    rotationPhase === "starting" ||
    rotationPhase === "waiting_start"

  return {
    instance,
    isLoading,
    isRefreshing,
    missingCredentials,
    error,
    scanMeta,
    lastRefreshedAt,
    rotationPhase,
    rotationElapsedMs,
    rotationResult,
    isRotating,
    activeAction,
    ipHistory,
    refresh,
    rediscover: () => discover(true),
    rotateIpv4,
    runPowerAction,
    clearHistory,
  }
}
