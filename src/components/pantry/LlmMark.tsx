import { MagicDustIcon } from '@/components/icons/SectionIcons';

export default function LlmMark() {
  return (
    <span role="img" aria-label="Inferred by LLM" title="Inferred by LLM" className="inline-flex text-highlight">
      <MagicDustIcon size={18} />
    </span>
  );
}
