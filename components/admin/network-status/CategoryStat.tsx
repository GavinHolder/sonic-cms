import { NOTICE_CATEGORY_LABELS, type NoticeCategory } from "@/lib/status-notices";
import styles from "./NoticeTabs.module.css";

// The word is always shown next to the icon, so colour and shape are never the only cue.
const LOOK: Record<NoticeCategory, { icon: string; tone: string }> = {
  outage: { icon: "bi-exclamation-triangle", tone: styles.outage },
  maintenance: { icon: "bi-clock", tone: styles.maintenance },
  info: { icon: "bi-info-circle", tone: styles.info },
};

/** "Outage" / "Maintenance" / "Information" with its icon: the first cell of a compact notice row. */
export default function CategoryStat({ category }: { category: NoticeCategory }) {
  const look = LOOK[category] ?? LOOK.info;
  return (
    <span className={`${styles.stat} ${look.tone}`}>
      <i className={`bi ${look.icon}`} aria-hidden="true" />
      {NOTICE_CATEGORY_LABELS[category] ?? category}
    </span>
  );
}
