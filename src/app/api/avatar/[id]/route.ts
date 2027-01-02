export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const issuer = process.env.OIDC_ISSUER?.replace(/\/$/, '');
  if (!issuer || !/^[0-9a-f-]{36}$/.test(id)) return new Response(null, { status: 404 });

  const picture = await fetch(`${issuer}/api/users/${id}/profile-picture.png`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!picture?.ok) return new Response(null, { status: 502 });

  return new Response(picture.body, {
    headers: {
      'Content-Type': picture.headers.get('Content-Type') ?? 'image/png',
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
