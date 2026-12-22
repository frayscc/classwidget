# 离线语音引擎维护与实测

## 选择

建议教室默认启用 **ZipVoice-Distill INT8，4 步，最多 2 线程**，保留原版 FP32 16 步供愿意等待的教师选择。双语模型共享语音参考，教师切换音色时无需换模型。原版与蒸馏版是两个可独立导入、独立升级的型号。常规教室只需部署后者。

- [k2-fsa ZipVoice 的上游模型卡](https://huggingface.co/k2-fsa/ZipVoice#4-license)说明代码采用 Apache-2.0，Emilia 预训练权重采用 CC BY-NC。仅限符合许可的非商业场景。商业部署应另行取得授权。署名与来源见 [第三方说明](../../tools/zipvoice/ZIPVOICE-NOTICE.txt)，随客户端保留。
- 没有从[上游演示站](https://zipvoice.github.io/)核实演示人物录音用于产品分发及克隆的独立授权。准备工具只按白名单读取模型资源，排除示例音频、测试目录与其他文件。请勿把下载的整个研究压缩包作为模型或音色包分发。
- 默认参考音频由 [Kokoro-82M v1.0](https://huggingface.co/hexgrad/Kokoro-82M) 的两个中文合成音色生成。来源、对应文本和授权说明见[预置清单](../../tools/zipvoice/presets/presets.json)。它们只作为几秒钟的静态提示，运行端不下载或运行 Kokoro。
- 采用 [sherpa-onnx 2.0.4](https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.4) C API 和 ONNX Runtime 1.28.2 Windows x64 CPU 版。按[上游示例](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/c-api-examples/zipvoice-tts-zh-en-c-api.c)加载中英文发音词典。中文词典与 tokens 取自 Distill 资源包，两版 tokens 哈希相同。声码器采用同一份 Vocos 24 kHz，取自[上游发布](https://github.com/k2-fsa/sherpa-onnx/releases/tag/vocoder-models)。

## 构建与离线校验

在仓库根目录操作。构建工作站需要 Visual Studio 2022 x64 C++ 工具、PowerShell、curl.exe 和 tar.exe。管理员工作站可用 Python 3.10+ 标准库准备文件和运行基准。教室不需要 Python、开发工具、显卡或独立服务。

```powershell
.\tools\zipvoice\build.ps1
python tools/zipvoice/prepare.py --model zipvoice-distill --accept-cc-by-nc
python tools/zipvoice/benchmark.py --model zipvoice-distill --threads 2
```

构建脚本校验 SDK、头文件与许可文件 SHA256，运行数字读法断言，生成 `.local/zipvoice/bin/`。发布时只需该目录的 worker、运行库和许可文本。检查依赖时未发现 CUDA、Python 或独立 VC++ 运行库导入。调试机器重复构建前先关闭自己的测试 worker，不要终止正在教学的桌面应用。

模型准备脚本固定来源及 SHA256。仅当确认可按上游许可使用时传入 `--accept-cc-by-nc`。导入两个型号时改用 `--model both`。`.local/zipvoice/zipvoice-distill/` 共 192,420,226 字节，`.local/zipvoice/zipvoice/` 共 557,213,354 字节。两个目录各含 encoder.onnx、decoder.onnx、vocoder.onnx、tokens.txt、lexicon.txt、lexicon-en-us.txt 和 variant.txt。只将这些目录交给管理员导入，参照[服务端维护](server.md)。请勿把存有上游归档的构建缓存目录整体放入镜像或安装包。资源版本由服务端导入命令指定。升级模型时先核对上游授权、摘要、文件清单和输入输出兼容性，用新的版本号发布。

## 本地调用

`cw-zipvoice.exe MODEL_DIR REFERENCE_WAV OUTPUT_WAV SPEED THREADS`。路径可为中文。向标准输入写两行 UTF-8 文本，依次为单行参考转录和目标文字。目标文字最多 16 KiB，参考文本最多 4 KiB。调用者需先把换行改为空格。路径与参数可出现在进程列表，文本仅通过管道传入。输出为单声道 24 kHz PCM16 WAV，标准输出仅返回 `loadMs`、`generateMs`、`audioMs`。速度范围 0.5–2，线程范围 1–4。

每次未命中缓存时，独立低优先级进程按需载入模型，合成结束即退出释放内存。进程内最多约 120 字节一段，优先按标点断句，片段间隔 125 ms。单任务输出时长上限约 10 分钟。宿主应限制总耗时及单次文本长度，停止任务时终止对应子进程，忽略失败产生的临时文件。失败码 2 表示参数错误，3 为参考 WAV 或输入无效，4 为模型错误，5 为合成失败，6 为输出失败，7 为输入读取等异常。底层引擎异常也可能返回其他非零退出码。不要记录用户的参考录音或待播文字。

## 本机实测

Windows 11 x64，Intel Core i5-12500T，12 逻辑处理器。两版均以 2 线程启动全新进程合成下列短句，包含文件加载，不使用播放缓存。`benchmark.py` 读取进程用户与内核 CPU 时间，再除以墙钟总时间与逻辑处理器数。峰值为约 15 ms 一次读取的进程峰值工作集。生成 RTF 为合成用时除以音频时长，端到端 RTF 另包含进程启动、模型加载和 WAV 写入。每项一条样本，测试期间机器还有其他开发任务。数字用于比较配置和发现风险，不是教室硬件性能承诺。

| 模型 | 文本 | 加载秒 | 合成秒 | 音频秒 | 总耗时秒 | 生成 RTF | 端到端 RTF | 平均整机 CPU 占比 | 峰值 MiB |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Distill | 中文 | 2.492 | 7.562 | 3.595 | 10.351 | 2.103 | 2.879 | 17.27% | 476.0 |
| Distill | 混读 | 2.515 | 3.646 | 2.845 | 6.413 | 1.281 | 2.253 | 17.65% | 457.8 |
| Distill | 英文 | 3.246 | 3.362 | 2.913 | 6.821 | 1.154 | 2.341 | 15.46% | 485.8 |
| 原版 | 中文 | 2.852 | 137.442 | 3.548 | 140.548 | 38.736 | 39.611 | 16.33% | 934.7 |
| 原版 | 混读 | 2.470 | 59.385 | 2.794 | 62.043 | 21.248 | 22.200 | 16.63% | 838.3 |
| 原版 | 英文 | 2.155 | 44.142 | 2.581 | 46.678 | 17.096 | 18.078 | 16.42% | 938.0 |

- 中文女声，1 倍速，「同学们请注意，下午三点在操场集合。」
- 中英混读男声，1 倍速，「请大家打开 English book，翻到第五页。」
- 英文女声，1.15 倍速，「Good morning, class. Please take your seats.」

另一轮 Distill 单线程中文生成 4.849 秒，CPU 占比 8.12%，三线程 3.098 秒、29.53%。课堂上建议最多两线程，优先给教学应用留资源。负载波动明显，不能保证实时播出，定时任务应提前生成。原版尤其不适合要求立即播放的场景。

抽听生成文件时，女声中文清楚，男声混读能辨认英文词组。首次实测发现上游词典忽略阿拉伯数字。补入读法处理后，确认「下午14:30请到3号楼」能读出时间和楼号。长段通知还验证了中文路径、分段和「8:00」，加载 1.954 秒、生成 9.873 秒、输出 15.053 秒。修改后复跑 Distill 三条短句，生成 RTF 分别为 1.421、2.258、1.572。坏 WAV、缺失转录和非法线程参数均未生成输出。

未在 Windows 10、8 GB 教室电脑、教室功放或 PPT/视频同播现场验收。本轮抽听不等于多人听感测试。特殊姓名、多音字、英语缩写、数学式与复杂时间仍应由教师先试听，必要时改写成读法。禁止以任何声线冒充他人。
