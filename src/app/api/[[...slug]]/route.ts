import { NextResponse } from "next/server";

/**
 * Any /api path without its own route answers with JSON instead of the HTML 404 page. Every real route is more
 * specific than this optional catch-all, so Next matches those first.
 */

const notFound = () => NextResponse.json({ error: "Not found." }, { status: 404, headers: { "cache-control": "no-store" } });

export const GET = notFound;
export const HEAD = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;
