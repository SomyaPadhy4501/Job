// Your resumes as one radio list: title, what kind it is, its match for the
// job and the best match. The tailor panel asks which one to tailor with it
// (TailorPanel.jsx), and the board's Auto-apply step which one to send
// (ApplyFlow.jsx). Each resume: { id, title, kind, score, rank, note? }.
// `blocked(r)`: why it can't be picked here ('' when it can).

const KIND = { latex: 'LaTeX', pdf: 'PDF, read into LaTeX', other: 'Word', tailored: 'Tailored' };

export default function ResumeOptions({ name, resumes, value, onPick, kinds = KIND, blocked = () => '' }) {
  return (
    <div className="tailor-choose-list" role="radiogroup">
      {resumes.map((r) => {
        const why = blocked(r);
        const on = !why && value === r.id;
        return (
          <label key={r.id} className={`tailor-choose-option${on ? ' is-on' : ''}${why ? ' is-disabled' : ''}`}>
            <input type="radio" name={name} checked={on} disabled={!!why} onChange={() => onPick(r)} />
            <span className="tailor-choose-title">{r.title}</span>
            <span className="tailor-choose-meta">
              {why ? (
                <span>{why}</span>
              ) : (
                <>
                  {kinds[r.kind] && <span className={`tailor-kind is-${r.kind}`}>{kinds[r.kind]}</span>}
                  {r.score != null && <span>{r.score}% match</span>}
                  {r.rank === 0 && <span>best match</span>}
                  {r.note && <span>{r.note}</span>}
                </>
              )}
            </span>
          </label>
        );
      })}
    </div>
  );
}
