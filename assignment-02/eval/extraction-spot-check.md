# Two-posting extraction spot-check

## Sources and review method

This was an AI-assisted source comparison performed with Codex at the student's request. It is not a claim that the student independently performed the review. The original PDFs were rendered and all nine pages were visually inspected alongside freshly read PDF text and the saved extraction JSON. The review used the actual postings, not synthetic fixtures. Both saved `source_sha256` values matched their original PDFs.

| Posting identifier | Original PDF | Saved extraction | Role and employer |
| --- | --- | --- | --- |
| `posting-1-805a7c356b3f` | `input/postings/posting-1.pdf` (5 pages) | `data/postings/posting-1-805a7c356b3f.json` | Software Engineer I (Full Stack), TD |
| `posting-2-630ae6452645` | `input/postings/posting-2.pdf` (4 pages) | `data/postings/posting-2-630ae6452645.json` | Software Developer (New or Recent Graduate), BMO |

Page references below refer to the original PDFs. **Correct** includes using `null` or an empty list when information is not stated. **Missing** means information present in the PDF was omitted from the appropriate JSON field. **Incorrect** means the saved value or classification disagreed with the PDF.

## Initial comparison

This table records the saved extractions before the corrections described below.

| Required field | Posting 1: TD | Posting 2: BMO |
| --- | --- | --- |
| Job title | **Correct.** Matches Software Engineer I (Full Stack), p. 1. | **Correct.** Matches Software Developer (New or Recent Graduate), p. 1. |
| Company | **Correct.** TD is explicitly identified in the posting, pp. 1-4. | **Correct.** BMO / BMO Financial Group is explicitly identified, pp. 2-4. |
| Location | **Correct.** Toronto, Ontario, Canada matches the work location on p. 1. | **Correct.** Toronto, ON, CAN on p. 1 is normalized to Toronto, ON, Canada. |
| Remote status | **Correct.** `onsite` represents the explicit Office Focused label on p. 1. No specific number of office days is claimed. | **Correct.** `unspecified`; a Toronto address is given, but no explicit remote, hybrid, or onsite arrangement is stated. |
| Required skills / technologies | **Incorrect.** Java, Spring/Spring Boot, REST APIs, Angular/TypeScript, SQL, Git, CI/CD, Agile, secure coding, and AI-assisted tools are supported by Required Experience, pp. 2-3. However, five entries from Preferred Experience were also placed in `required_skills`: NoSQL, cloud development, production support, design/review/knowledge sharing, and mentoring. | **Missing.** QA/testing, cloud, microservices, integration, TDD, SDLC, troubleshooting, communication, and collaboration are captured, pp. 2-3. Algorithms and data structures are explicitly stated in the role description on p. 1 but were omitted from `required_skills`. |
| Preferred skills / technologies | **Missing.** `preferred_skills` was empty despite six Preferred Experience bullets on p. 3. Five appeared under required skills instead; banking/financial-services/credit experience was omitted entirely. | **Correct.** Empty list; no separate preferred or asset qualifications are stated. Foundational and intermediate proficiency headings on p. 2 do not mean optional qualifications. |
| Experience level | **Correct.** Preserves the explicit 3+ years of enterprise full-stack development, p. 2, rather than guessing from Engineer I. | **Correct.** Preserves the stated typical 1-3 years of relevant experience, p. 3, despite the new/recent graduate wording in the title. |
| Education requirements | **Correct.** Degree or technical qualification in CS, software engineering, or a related discipline, or equivalent relevant experience, p. 2. | **Correct.** Related post-secondary degree or an equivalent combination of education and experience, p. 3. |
| Salary range, currency and period | **Correct.** Minimum 69700, maximum 98400, and CAD match p. 1. `period: null` is appropriate because no pay period is explicitly attached to the range. Weekly working hours do not establish a salary period. | **Correct.** Minimum 55500 and maximum 120000 match p. 3. `currency: null` avoids inferring CAD from location or `$`. `period: null` avoids treating Salaried as an explicit annual period. The general first-year wording applies to commission roles and does not establish this role's pay period. |
| Key responsibilities | **Correct.** Captures full-stack delivery, APIs/microservices, testing/reviews, design, CI/CD, production incidents, collaboration, and engineering standards, pp. 1-2. | **Correct.** Captures requirements/specifications, implementation, maintenance, security/error-handling standards, technology evaluation, release/version control, and system design, p. 1. These are summaries rather than verbatim copies. |
| Explicit interview process | **Correct.** Contacting selected candidates to schedule an interview and communicating outcomes by email/phone match Interview Process, p. 4. | **Correct.** Empty list. Accommodation/recruiter information on p. 4 does not describe interview stages or selection steps. |
| Technical assessments | **Correct.** Empty list; no coding test or technical assessment is explicitly described. | **Correct.** Empty list. TDD and QA/testing on p. 2 are job qualifications, not candidate assessment steps. |
| Competency / values language | **Correct.** Analytical/problem-solving skills, communication, ownership/accountability, and independent delivery in a cross-functional team match p. 3. | **Correct.** Creative thinking, relationships, emotional agility, adaptability, learning agility, and risk-informed decisions match pp. 2-3. Communication/teamwork and analytical skills are also captured in `required_skills`. |

## Findings and changes

### 1. TD required versus preferred experience

The visible PDF places the Preferred Experience heading before six bullets on p. 3. The PDF text reader emits that heading after the bullets. On p. 2, Required Experience is similarly emitted after its list. Comparing only saved `raw_text` with the extraction would miss this ordering problem.

The saved TD JSON was corrected directly from the visible PDF:

- Moved NoSQL databases, cloud development, production support, design/review/knowledge sharing, and mentoring from `required_skills` to `preferred_skills`.
- Added the omitted preferred banking, financial-services, credit-platform, or credit-decisioning experience.
- Kept the explicitly required technologies and AI-assisted development experience in `required_skills`.

### 2. BMO omitted requirements

The role description on p. 1 explicitly mentions algorithms, data structures, and programming languages. Added `Algorithms` and `Data structures` to the saved BMO `required_skills`. Programming was already present.

These were manual corrections of saved extraction data, not a new model extraction. The application source, PDFs, saved `raw_text`, original extraction timestamps, and source hashes were not changed. The reading-order limitation remains in the PDF parser; this review does not claim to have fixed it for future PDFs.

## Recheck after correction

Both corrected JSON files were reread and checked against the same original PDFs. Both also passed `PostingFileSchema` validation and retained matching source hashes.

| Rechecked field | Result |
| --- | --- |
| TD required skills | **Correct after correction.** The five misplaced preferred entries are no longer in `required_skills`; the original required technologies remain. |
| TD preferred skills | **Correct after correction.** All six preferred categories on p. 3 are represented, including the previously omitted banking/credit experience. |
| BMO required skills | **Correct after correction.** Algorithms and data structures from p. 1 are now included alongside the previously captured skills. |
| Remaining fields in both postings | **Unchanged and rechecked.** Titles, employers, locations, remote status, experience, education, salary handling, responsibilities, and interview signals remain consistent with the initial comparison above. |

No paid API call or model re-extraction was made for this check. The corrections do not demonstrate that the model will classify these fields correctly on a future extraction.

## Refreshing later outputs

Existing market analysis and probe-map files may predate these corrections. To rebuild them using the corrected saved postings, run:

```powershell
npm run analyze-market -- --debug
npm run build-profile -- --debug
```

Use the normal market command so it reuses the corrected posting JSON. `--force` would replace those manual corrections with fresh model output and would require another PDF spot-check. Future parser improvements should preserve the visual order of headings and their lists, followed by re-extraction and another comparison.
