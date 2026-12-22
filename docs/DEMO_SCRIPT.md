# Five-minute demonstration script

**Before you start.** Run the Windows steps in [`WINDOWS_SETUP.md`](WINDOWS_SETUP.md) (or the Linux steps in the README).
Both the API and the web app must be running. The banner at the top of every page says the data is **synthetic**.

| Time | Say                                                                                                                                   | Do                                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 0:00 | "GHOSTLINE finds what a project dashboard does not show. Everything here is a fictional company, and no real Jira site is connected." | Open the **Command Center**. Point at the synthetic banner and the metrics.                              |
| 0:40 | "Each finding comes from a named rule. Here are all four detector families."                                                          | Show _Findings by detector_: Reality Gap, Hidden Dependency, Knowledge Island, Silent Risk.              |
| 1:10 | "Let's investigate a release that is marked ready while its security review is still open."                                           | Open **Findings**, filter Detector to _Reality Gap_, click "Release REL-1 … open required review".       |
| 1:50 | "The evidence is the original text, with the exact location and the source timestamp."                                                | On the **Investigation** page, show the rule, the evidence excerpts, and the source links.               |
| 2:20 | "Now we propose a change. A proposal does not write anything."                                                                        | Click **Propose evidence comment on REL-1**.                                                             |
| 2:40 | "An approver reviews the exact operation. Approving records a decision; it still writes nothing."                                     | Switch identity to **Bob · approver**. Open **Approvals**, click **Approve…**, read the dialog, confirm. |
| 3:10 | "Execution checks everything again. If the evidence changed, the write is refused. Here it is still valid."                           | Switch to **Dave · executor**, click **Execute in demo…**, confirm. Point at the result.                 |
| 3:40 | "Every decision is in the audit timeline, read-only."                                                                                 | Open **Audit**. Filter Result to _SUCCESS_. Point at `EXECUTION_SUCCESS`.                                |
| 4:00 | "The dependency graph shows what must finish first."                                                                                  | Open **Reality Map** with `?issue=OPS-8`. Select OPS-8, click _Toggle upstream_.                         |
| 4:30 | "Restart the API and nothing is lost: findings, decisions and the audit trail persist."                                               | Stop and start the API. Refresh **Audit**.                                                               |

**Do not claim** in the demo: that the app reads a live Jira site, that the Forge app is installed, or that PostgreSQL is
running unless you started it. Each of these is documented as unverified.
