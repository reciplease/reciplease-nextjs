// A person's profile picture from their sign-in provider. Their name is always beside it,
// so it is decorative; someone without a picture gets nothing.
const POCKET_ID_PICTURE = /^https:\/\/[^/]+\/api\/users\/([0-9a-f-]{36})\/profile-picture\.png$/;

function servedFromHere(src: string): string {
  const id = POCKET_ID_PICTURE.exec(src)?.[1];
  return id ? `/api/avatar/${id}` : src;
}

export default function Avatar({ src }: { src?: string | null }) {
  if (!src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={servedFromHere(src)} alt="" referrerPolicy="no-referrer" className="h-6 w-6 shrink-0 rounded-full object-cover" />
  );
}
