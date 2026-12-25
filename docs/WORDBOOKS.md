# Word books

2026-12-25. Custom word books can now be created from scratch via **Make a word book** in the word book library (**Add a word book**), beside **Import…**, in addition to creating a book from **Sources**.

Ten books, ordered as a learning path:

| Book | Level | Words | Source | Licence |
|---|---|---|---|---|
| Starter 1000 | Primary school | 1,000 | NGSL 1.2, ranks 1 to 1,000 | CC BY-SA 4.0 |
| Junior high 中考 | Junior high school | 1,601 | ECDICT tag zk | MIT |
| Senior high 高考 | Senior high school | 3,674 | ECDICT tag gk | MIT |
| CET-4 四级 | University | 3,846 | ECDICT tag cet4 | MIT |
| CET-6 六级 | University | 5,406 | ECDICT tag cet6 | MIT |
| Postgraduate 考研 | Postgraduate entrance | 4,801 | ECDICT tag ky | MIT |
| General English 2800 | Study abroad | 2,809 | NGSL 1.2 | CC BY-SA 4.0 |
| Academic English 960 | Study abroad | 959 | NAWL 1.2 | CC BY-SA 4.0 |
| TOEIC 1250 | Work | 1,247 | TOEIC Service List 1.2 | CC BY-SA 4.0 |
| Business English 1700 | Work | 1,744 | Business Service List 1.20 | CC BY-SA 4.0 |

There is no machine-readable, redistributable copy of the 义务教育 appendix, so primary school gets the 1,000 most frequent NGSL words instead, labelled as such. IELTS and TOEFL get no book of their own. For both, the honest substitute is General English 2800 followed by Academic English 960: the NAWL authors report that NGSL plus NAWL cover about 92% of the words in their 288-million-word academic corpus.

Order inside a book: NGSL-family books keep their published frequency order and NAWL its alphabetical order. The ECDICT books are sorted by the COCA frequency rank ECDICT records, then the BNC rank, so a learner meets the commonest words first; the official lists themselves are alphabetical.

Each book file holds its id, title, level, word count, source, source URL, licence, licence URL, retrieval date and the headwords. No glosses or parts of speech are shipped. A word's meaning comes from the app's own lookup the first time Review needs it.

## Rebuilding

```
node scripts/build-wordbooks.js --cache <folder>
```

The script downloads the NGSL-family CSVs from `https://www.newgeneralservicelist.com/s/` and ECDICT's `ecdict.csv` (66 MB) from `https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv` into the cache folder, which stays outside the repository, and rewrites every book and the generated catalog `packages/core/src/wordbook-catalog.ts`. The sources were retrieved on 2026-11-03.
