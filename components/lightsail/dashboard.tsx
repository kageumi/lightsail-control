"use client"

import {
  AlertCircleIcon,
  ArrowRight01Icon,
  Clock01Icon,
  Copy01Icon,
  Delete02Icon,
  Globe02Icon,
  Loading03Icon,
  PlayIcon,
  RefreshIcon,
  RotateClockwiseIcon,
  ServerStack01Icon,
  StopIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { type RotationPhase, useLightsailManager } from "@/hooks/use-lightsail-manager"
import { cn } from "@/lib/utils"

const ROTATION_STEPS: { phase: RotationPhase; label: string }[] = [
  { phase: "stopping", label: "关机" },
  { phase: "waiting_stop", label: "等待停止" },
  { phase: "starting", label: "开机" },
  { phase: "waiting_start", label: "获取 IP" },
]

function getStateBadgeInfo(state: string): {
  label: string
  variant: "success" | "warning" | "secondary" | "destructive"
  pulse: boolean
} {
  switch (state) {
    case "running":
      return { label: "运行中", variant: "success", pulse: true }
    case "stopped":
      return { label: "已关机", variant: "secondary", pulse: false }
    case "stopping":
      return { label: "关机中", variant: "warning", pulse: true }
    case "pending":
      return { label: "启动中", variant: "warning", pulse: true }
    case "rebooting":
      return { label: "重启中", variant: "warning", pulse: true }
    default:
      return { label: state, variant: "secondary", pulse: false }
  }
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}m ${rem}s`
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "-"
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(iso))
  } catch {
    return iso
  }
}

export function LightsailDashboard() {
  const [confirmRotate, setConfirmRotate] = useState(false)
  const [copiedValue, setCopiedValue] = useState<string | null>(null)

  const {
    instance,
    isLoading,
    isRefreshing,
    missingCredentials,
    error,
    lastRefreshedAt,
    rotationPhase,
    rotationElapsedMs,
    rotationResult,
    isRotating,
    activeAction,
    ipHistory,
    refresh,
    rediscover,
    rotateIpv4,
    runPowerAction,
    clearHistory,
  } = useLightsailManager()

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedValue(text)
      window.setTimeout(() => {
        setCopiedValue((prev) => (prev === text ? null : prev))
      }, 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  const busy = isLoading || isRotating || activeAction !== null
  const currentStepIndex = ROTATION_STEPS.findIndex((s) => s.phase === rotationPhase)

  return (
    <div className="min-h-svh bg-background text-foreground">
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6 sm:py-8">
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-xl border bg-card shadow-xs">
              <HugeiconsIcon icon={ServerStack01Icon} className="size-4 text-primary" />
            </div>
            <h1 className="text-base font-semibold tracking-tight">Lightsail</h1>
            {instance && (
              <Badge variant="outline" className="font-mono text-[11px]">
                {instance.region}
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refresh()}
              disabled={busy || isRefreshing}
            >
              <HugeiconsIcon
                icon={isRefreshing ? Loading03Icon : RefreshIcon}
                className={cn("size-3.5", isRefreshing && "animate-spin")}
              />
              刷新
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void rediscover()}
              disabled={busy}
            >
              <HugeiconsIcon icon={Globe02Icon} className="size-3.5" />
              重扫
            </Button>
          </div>
        </header>

        {/* Missing Credentials */}
        {missingCredentials && (
          <Card>
            <CardContent className="flex items-center justify-between gap-3 py-4 text-sm">
              <span>未配置 AWS 凭证（AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY）</span>
              <Button size="sm" onClick={() => void rediscover()} disabled={isLoading}>
                重试
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Error Alert */}
        {error && (
          <Alert variant="destructive">
            <div className="flex items-center gap-2">
              <HugeiconsIcon icon={AlertCircleIcon} className="size-4 shrink-0" />
              <AlertDescription className="opacity-100">{error}</AlertDescription>
            </div>
          </Alert>
        )}

        {/* Loading */}
        {isLoading && !instance && !missingCredentials && (
          <Card>
            <CardContent className="flex items-center justify-center gap-2.5 py-10 text-sm text-muted-foreground">
              <HugeiconsIcon icon={Loading03Icon} className="size-4 animate-spin" />
              扫描中...
            </CardContent>
          </Card>
        )}

        {/* Empty */}
        {!isLoading && !instance && !missingCredentials && !error && (
          <Card>
            <CardContent className="flex items-center justify-between gap-3 py-6 text-sm">
              <span className="text-muted-foreground">未找到实例</span>
              <Button size="sm" variant="outline" onClick={() => void rediscover()}>
                重扫
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Main Instance View */}
        {instance && (
          <>
            {/* Hero IPv4 & Power Control Card */}
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-base">{instance.name}</CardTitle>
                  {(() => {
                    const info = getStateBadgeInfo(instance.state)
                    return (
                      <Badge variant={info.variant}>
                        <span
                          className={cn(
                            "size-1.5 rounded-full bg-current",
                            info.pulse && "animate-pulse"
                          )}
                        />
                        {info.label}
                      </Badge>
                    )
                  })()}
                  <Badge variant={instance.isStaticIp ? "warning" : "outline"}>
                    {instance.isStaticIp ? "静态 IP" : "动态 IP"}
                  </Badge>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                {/* Public IPv4 Display */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/40 px-4 py-3.5">
                  <div className="font-mono text-2xl font-semibold tracking-tight sm:text-3xl">
                    {instance.publicIpAddress ?? "无公网 IP"}
                  </div>
                  {instance.publicIpAddress && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void copyText(instance.publicIpAddress!)}
                    >
                      <HugeiconsIcon
                        icon={copiedValue === instance.publicIpAddress ? Tick02Icon : Copy01Icon}
                        className="size-3.5"
                      />
                      {copiedValue === instance.publicIpAddress ? "已复制" : "复制"}
                    </Button>
                  )}
                </div>

                {/* Rotation Result Diff Banner */}
                {rotationPhase === "done" && rotationResult && (
                  <Alert variant={rotationResult.changed ? "success" : "warning"}>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2 font-mono">
                        <HugeiconsIcon icon={Tick02Icon} className="size-4 shrink-0" />
                        <span>{rotationResult.oldIp ?? "-"}</span>
                        <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
                        <span className="font-semibold">{rotationResult.newIp}</span>
                      </div>
                      <span className="font-mono opacity-80">
                        {formatDuration(rotationResult.durationMs)}
                      </span>
                    </div>
                  </Alert>
                )}

                {/* Rotation Progress Steps */}
                {isRotating && (
                  <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 font-medium">
                        <HugeiconsIcon icon={Loading03Icon} className="size-3.5 animate-spin" />
                        更换 IPv4 中…
                      </span>
                      <span className="font-mono text-muted-foreground">
                        {formatDuration(rotationElapsedMs)}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {ROTATION_STEPS.map((step, idx) => {
                        const isDone = idx < currentStepIndex
                        const isCurrent = idx === currentStepIndex
                        return (
                          <div
                            key={step.phase}
                            className={cn(
                              "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs",
                              isCurrent && "border-primary bg-primary/10 font-medium text-primary",
                              isDone &&
                                "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                              !isCurrent && !isDone && "text-muted-foreground opacity-60"
                            )}
                          >
                            <span className="font-mono text-[10px]">{idx + 1}.</span>
                            <span>{step.label}</span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                <Separator />

                {/* Primary & Secondary Actions */}
                <div className="flex flex-col gap-3">
                  {!confirmRotate ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        onClick={() => setConfirmRotate(true)}
                        disabled={
                          busy || instance.state === "pending" || instance.state === "stopping"
                        }
                      >
                        <HugeiconsIcon icon={RotateClockwiseIcon} className="size-4" />
                        更换 IPv4
                      </Button>

                      <Button
                        variant="outline"
                        onClick={() => void runPowerAction("start")}
                        disabled={busy || instance.state === "running"}
                      >
                        <HugeiconsIcon
                          icon={activeAction === "start" ? Loading03Icon : PlayIcon}
                          className={cn("size-3.5", activeAction === "start" && "animate-spin")}
                        />
                        开机
                      </Button>

                      <Button
                        variant="outline"
                        onClick={() => void runPowerAction("stop")}
                        disabled={busy || instance.state === "stopped"}
                      >
                        <HugeiconsIcon
                          icon={activeAction === "stop" ? Loading03Icon : StopIcon}
                          className={cn("size-3.5", activeAction === "stop" && "animate-spin")}
                        />
                        关机
                      </Button>

                      <Button
                        variant="ghost"
                        onClick={() => void runPowerAction("reboot")}
                        disabled={busy || instance.state !== "running"}
                      >
                        <HugeiconsIcon
                          icon={activeAction === "reboot" ? Loading03Icon : RefreshIcon}
                          className={cn("size-3.5", activeAction === "reboot" && "animate-spin")}
                        />
                        重启
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
                      <span className="text-xs font-medium">确认更换 IPv4？</span>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setConfirmRotate(false)}
                        >
                          取消
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => {
                            setConfirmRotate(false)
                            void rotateIpv4()
                          }}
                        >
                          确认
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Instance Basic Info Card */}
            <Card>
              <CardHeader>
                <CardTitle>实例信息</CardTitle>
                {lastRefreshedAt && (
                  <CardAction>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {formatDateTime(lastRefreshedAt)}
                    </span>
                  </CardAction>
                )}
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
                  <div className="rounded-xl border bg-muted/30 p-2.5">
                    <div className="text-muted-foreground">名称</div>
                    <div className="mt-1 font-mono font-medium">{instance.name}</div>
                  </div>
                  <div className="rounded-xl border bg-muted/30 p-2.5">
                    <div className="text-muted-foreground">可用区</div>
                    <div className="mt-1 font-mono font-medium">{instance.availabilityZone}</div>
                  </div>
                  <div className="rounded-xl border bg-muted/30 p-2.5">
                    <div className="text-muted-foreground">规格</div>
                    <div className="mt-1 font-mono font-medium">
                      {instance.hardware.cpuCount}C · {instance.hardware.ramSizeInGb}G ·{" "}
                      {instance.hardware.diskSizeInGb}G
                    </div>
                  </div>
                  <div className="rounded-xl border bg-muted/30 p-2.5">
                    <div className="text-muted-foreground">系统</div>
                    <div className="mt-1 font-medium">
                      {instance.blueprintName} ({instance.bundleId})
                    </div>
                  </div>
                  <div className="rounded-xl border bg-muted/30 p-2.5">
                    <div className="text-muted-foreground">私网 IP</div>
                    <div className="mt-1 font-mono font-medium">
                      {instance.privateIpAddress ?? "-"}
                    </div>
                  </div>
                  <div className="rounded-xl border bg-muted/30 p-2.5">
                    <div className="text-muted-foreground">用户名 / 流量</div>
                    <div className="mt-1 font-mono font-medium">
                      {instance.username ?? "-"} /{" "}
                      {instance.monthlyTransferGb ? `${instance.monthlyTransferGb} GB` : "-"}
                    </div>
                  </div>
                  {instance.ipv6Addresses.length > 0 && (
                    <div className="col-span-2 rounded-xl border bg-muted/30 p-2.5">
                      <div className="text-muted-foreground">IPv6</div>
                      <div className="mt-1 font-mono text-[11px] break-all">
                        {instance.ipv6Addresses.join(", ")}
                      </div>
                    </div>
                  )}
                  <div className="rounded-xl border bg-muted/30 p-2.5">
                    <div className="text-muted-foreground">创建时间</div>
                    <div className="mt-1 font-mono font-medium">
                      {formatDateTime(instance.createdAt)}
                    </div>
                  </div>
                </div>

                {instance.ports.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-xs text-muted-foreground">端口</span>
                    {instance.ports.map((p, idx) => (
                      <Badge
                        key={`${p.protocol}-${p.fromPort}-${p.toPort}-${idx}`}
                        variant="outline"
                        className="font-mono text-[11px]"
                      >
                        {p.protocol.toUpperCase()}{" "}
                        {p.fromPort === p.toPort ? p.fromPort : `${p.fromPort}-${p.toPort}`}
                      </Badge>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* IP Change History Card */}
            {ipHistory.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <HugeiconsIcon icon={Clock01Icon} className="size-4 text-muted-foreground" />
                    更换历史
                  </CardTitle>
                  <CardAction>
                    <Button variant="ghost" size="xs" onClick={clearHistory}>
                      <HugeiconsIcon icon={Delete02Icon} className="size-3" />
                      清空
                    </Button>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  <div className="divide-y rounded-xl border">
                    {ipHistory.map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2 font-mono">
                          <span className="text-muted-foreground">{item.oldIp ?? "-"}</span>
                          <HugeiconsIcon
                            icon={ArrowRight01Icon}
                            className="size-3.5 text-muted-foreground"
                          />
                          <span className="font-semibold">{item.newIp}</span>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label="复制"
                            onClick={() => void copyText(item.newIp)}
                          >
                            <HugeiconsIcon
                              icon={copiedValue === item.newIp ? Tick02Icon : Copy01Icon}
                              className="size-3"
                            />
                          </Button>
                        </div>
                        <div className="flex items-center gap-3 font-mono text-[11px] text-muted-foreground">
                          <span>{formatDuration(item.durationMs)}</span>
                          <span>{formatDateTime(item.timestamp)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </main>
    </div>
  )
}
