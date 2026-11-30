import React from 'react';
import styles from './styles.module.css';

/**
 * Vertical step flow for explaining a procedure, such as what a skill does.
 * All text is rendered (nothing is hidden behind a click), so the content stays
 * readable in the static HTML and to machine consumers of the page.
 *
 * Content is passed in from MDX so the copy stays in the doc, not the component.
 * Each step: { title, does, gets }. `does` and `gets` accept React nodes so
 * links and inline code render.
 */
export default function SkillFlow({ steps = [] }) {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  return (
    <ol className={styles.flow}>
      {steps.map((step, i) => (
        <li key={step.title} className={styles.step}>
          <div className={styles.marker} aria-hidden="true">
            <span className={styles.num}>{i + 1}</span>
          </div>
          <div className={styles.card}>
            <h4 className={styles.title}>{step.title}</h4>
            <p className={styles.does}>{step.does}</p>
            {step.gets ? (
              <div className={styles.gets}>
                <span className={styles.getsLabel}>You get</span>
                <span className={styles.getsBody}>{step.gets}</span>
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
