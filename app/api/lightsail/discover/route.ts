import {
  discoverFirstInstance,
  jsonNoStore,
  lightsailErrorResponse,
} from "@/lib/lightsail/client"

export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const result = await discoverFirstInstance()
    return jsonNoStore(result)
  } catch (err) {
    return lightsailErrorResponse(err, "扫描 Lightsail 区域失败")
  }
}
