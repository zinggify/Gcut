# Slice Delete Filter

按 `/Users/zyy/Downloads/切片/5星/_分析/删除标准.md` 把新切片里的疑似应删除片段复制到复查文件夹。

它不会删除或移动原切片，只会复制候选文件，并生成审核表，方便回看原片和时间段。

## 默认输入输出

- 输入切片目录：`/Users/zyy/Downloads/切片/work/切片文件_合并短片_去Logo_去重`
- 输出复查目录：`/Users/zyy/Downloads/切片/work/切片文件_合并短片_去Logo_去重/0000待删除_按标准复制`
- 参考标准：`/Users/zyy/Downloads/切片/5星/_分析/删除标准.md`
- 参考 embedding：`/Users/zyy/context-infra/adhoc_jobs/slice_filter_phase1/data/embeddings_full.npz`

## 运行

```bash
/Users/zyy/context-infra/.venv/bin/python slice_delete_filter/filter_slices.py
```

## 输出

- 复制出来的候选切片：按原项目/文件夹结构保存
- `_审核表.csv`：每个候选的原切片、复制位置、对应原片、时间段、命中规则
- `_候选明细.jsonl`：机器可读版本
- `_报告.md`：本次筛选统计
- `_cache/target_embeddings.npz`：新切片的 CLIP embedding 缓存，二次运行会复用

