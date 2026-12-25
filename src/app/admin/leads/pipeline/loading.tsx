import styles from '../../gesprekken/_v2/inbox.module.css';

/** Shown the moment the pipeline is opened, while its leads are read: the board's shape, so the click answers at once. */
export default function PipelineLoading() {
  return (
    <div className={`${styles.tokens} ${styles.app} ${styles.boardwrap}`} style={{ height: 'calc(100svh - 70px)' }} data-screen="pipe" aria-busy="true">
      <section className={styles.board} style={{ flex: 1, minHeight: 0 }}>
        <div className={styles.bhead}>
          <div className={styles.skel} style={{ width: 230, height: 34 }} />
          <span className={styles.sum}>Pipeline laden…</span>
        </div>
        <div className={styles.cols} style={{ ['--cols' as string]: 5 }}>
          {[3, 4, 2, 2, 1].map((cards, i) => (
            <div key={i} className={styles.colm}>
              <div className={styles.colh}>
                <div className={styles.skel} style={{ width: 110, height: 16 }} />
              </div>
              <div className={styles.cards}>
                {Array.from({ length: cards }, (_, j) => (
                  <div key={j} className={styles.skel} style={{ height: 86 }} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
