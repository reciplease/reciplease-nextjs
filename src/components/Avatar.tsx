// A person's profile picture from their sign-in provider. Their name is always beside it,
// so it is decorative; someone without a picture gets nothing.
export default function Avatar({ src }: { src?: string | null }) {
  if (!src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" referrerPolicy="no-referrer" className="h-6 w-6 shrink-0 rounded-full object-cover" />
  );
}
