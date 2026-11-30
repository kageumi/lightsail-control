import { NextResponse } from "next/server"

import {
  discoverFirstInstance,
  LightsailApiError,
  MissingCredentialsError,
} from "@/lib/lightsail/client"

export const dynamic = "force-dynamic"

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
}

export async function GET() {
  try {
    const result = await discoverFirstInstance()
    return NextResponse.json(result, { headers: NO_STORE_HEADERS })
  } catch (err) {
    if (err instanceof MissingCredentialsError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status, headers: NO_STORE_HEADERS }
      )
    }
    if (err instanceof LightsailApiError) {
      return NextResponse.json(
        { error: err.message, code: err.awsCode },
        { status: err.status, headers: NO_STORE_HEADERS }
      )
    }
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "扫描 Lightsail 区域失败",
        code: "INTERNAL_ERROR",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    )
  }
}
