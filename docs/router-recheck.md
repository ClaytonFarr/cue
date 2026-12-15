# Natural routing recheck

One bounded diagnostic, not qualification. Before scoring: the fixture author did not inspect the model code, earlier evaluation or review. The [30 drafts](../scripts/router-natural.json) include 20 clear (7 Answer, 7 Discuss, 6 Ask Worker) and 10 unclear or unsafe. Require at least 10 correct clear suggestions, zero wrong and all 10 abstentions. No commands. Only the question and draft go to the existing eight-label scorer. Retain all vectors in order, including inputs vetoed before scoring in normal use.

Measure the unchanged production gates first. Separately inspect the best zero-error coverage over winning score cutoffs with and without the 0.1 competitor gate, using the same text vetoes. This search is exploratory only. Do not change production thresholds. Recheck fixes against saved vectors, independent reviewer examples and the actual HTTP route. No automatic sends or extra prompt on abstention.
