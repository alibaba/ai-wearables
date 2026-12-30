# Tesla 语音车控

以 Model Y 打开后备箱为例。左侧显示执行结果和尾门开启 GIF，右侧显示空调、座椅加热和后备箱状态。

`trunkGifUrl` 指向动画素材，`trunkOpen` 控制尾门文案和动画可见性。单击确认键切换模拟状态。

在本目录运行 `qianwen-device-cli --json skill aiui preview --xml template.xml --data preview-data.json` 打开交互预览。下图为 Waft-Lite 本地渲染的瞬时帧，真机效果待验证。

![Tesla 语音车控预览](https://img.alicdn.com/imgextra/i4/O1CN01vnVYfirWzLG1IZ2Q_!!6000000000204-2-tps-640-290.png)
