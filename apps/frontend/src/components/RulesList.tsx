import styles from './RulesList.module.css'

/** The server's rules as people read them: numbered, in the administrators' own words. */
export function RulesList({ rules }: { rules: string[] }) {
  return (
    <ol className={styles.rules}>
      {rules.map((rule, n) => (
        // Two rules may read the same: the place tells them apart.
        <li key={n}>{rule}</li>
      ))}
    </ol>
  )
}
