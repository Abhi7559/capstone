import type { NextApiRequest, NextApiResponse } from "next";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "GET") {
    return res.status(405).json({ detail: "Method not allowed" });
  }

  const { id } = req.query;
  const backendHost =
    process.env.BACKEND_API_URL ||
    process.env.NEXT_PUBLIC_BACKEND_URL ||
    "http://127.0.0.1:8000";

  const cleanBackendHost = backendHost.replace(/\/+$/, "");
  const targetUrl = `${cleanBackendHost}/task_management/api/v1/tasks/${id}/attachment/download`;

  try {
    const authHeader = req.headers.authorization || "";
    const headers: Record<string, string> = {};
    if (authHeader) headers.Authorization = authHeader;

    const backendRes = await fetch(targetUrl, {
      method: "GET",
      headers,
    });

    const data = await backendRes.json().catch(() => ({}));
    return res.status(backendRes.status).json(data);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return res.status(502).json({
      detail: `Backend service unavailable: ${message}`,
    });
  }
}
