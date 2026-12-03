import type { NextApiRequest, NextApiResponse } from "next";

export const config = {
  api: {
    bodyParser: false, // Stream file upload body directly to backend
  },
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  const { id } = req.query;
  const backendHost =
    process.env.BACKEND_API_URL ||
    process.env.NEXT_PUBLIC_BACKEND_URL ||
    "http://127.0.0.1:8000";

  const cleanBackendHost = backendHost.replace(/\/+$/, "");
  const targetUrl = `${cleanBackendHost}/task_management/api/v1/tasks/${id}/attachment`;

  try {
    const authHeader = req.headers.authorization || "";
    const headers: Record<string, string> = {};
    if (authHeader) headers.Authorization = authHeader;
    if (req.headers["content-type"]) {
      headers["content-type"] = req.headers["content-type"];
    }

    const init: RequestInit & { duplex?: string } = {
      method: req.method,
      headers,
      body: req.method === "POST" ? (req as unknown as BodyInit) : undefined,
      duplex: "half",
    };

    const backendRes = await fetch(targetUrl, init);
    const data = await backendRes.json().catch(() => ({}));
    return res.status(backendRes.status).json(data);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return res.status(502).json({
      detail: `Backend service unavailable: ${message}`,
    });
  }
}
