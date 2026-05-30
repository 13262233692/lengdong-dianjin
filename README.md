# Protein Dynamics Viewer - 蛋白质分子动力学可视化系统

一个基于 Python (MDAnalysis) 后端和 React 前端的全栈应用，用于可视化蛋白质分子动力学轨迹的拉马钱德兰图。

## 功能特性

- 🧬 **二面角计算**: 使用 MDAnalysis 计算蛋白质主链的 Phi/Psi 二面角
- 📊 **拉马钱德兰图**: 使用 D3.js 绘制交互式拉马钱德兰散点分布图
- ⏱️ **时间轴播放**: 提供时间轴滑块和播放控制，实时观察蛋白质折叠过程
- 🎯 **区域标记**: 标记 β-sheet、α-helix 等优选构象区域
- 📈 **统计信息**: 实时显示二级结构含量统计
- 🎨 **现代UI**: 深色主题，玻璃态设计，流畅动画

## 项目结构

```
lengdong-dianjin/
├── backend/                 # Python 后端
│   ├── app.py              # Flask API 服务器
│   ├── dihedral_analysis.py # MDAnalysis 二面角计算模块
│   ├── requirements.txt    # Python 依赖
│   └── data/               # 轨迹数据目录
└── frontend/               # React 前端
    ├── package.json        # Node.js 依赖
    ├── public/
    │   └── index.html
    └── src/
        ├── App.js          # 主应用组件
        ├── App.css
        ├── index.js
        ├── index.css
        └── components/
            ├── RamachandranPlot.js  # D3.js 拉马钱德兰图
            └── TimelineSlider.js     # 时间轴滑块
```

## 快速开始

### 1. 启动后端服务器

```bash
cd backend
pip install -r requirements.txt
python app.py
```

后端将在 `http://localhost:5000` 启动

### 2. 启动前端应用

```bash
cd frontend
npm install
npm start
```

前端将在 `http://localhost:3000` 启动

## API 接口

| 端点 | 方法 | 描述 |
|------|------|------|
| `/api/health` | GET | 健康检查 |
| `/api/trajectory/info` | GET | 获取轨迹信息 |
| `/api/dihedrals/frame/<frame>` | GET | 获取指定帧的二面角数据 |
| `/api/dihedrals/all` | GET | 获取所有帧的二面角数据 |
| `/api/dihedrals/range` | GET | 获取指定范围帧的数据 |

## 使用说明

### 示例数据模式

默认使用模拟数据演示蛋白质折叠过程：

- **Phase 1 (0-30%)**: 无序状态，二面角随机分布
- **Phase 2 (30-70%)**: 折叠中，点逐渐聚集到优选区域
- **Phase 3 (70-100%)**: 折叠完成，形成稳定的二级结构

### 使用真实轨迹文件

1. 将 `.pdb` 拓扑文件和 `.dcd` 轨迹文件放入 `backend/data/` 目录
2. 修改 API 调用，移除 `?sample=true` 参数
3. 指定文件名：`?topology=protein.pdb&trajectory=traj.dcd`

## 技术栈

**后端**:
- Python 3.8+
- Flask - Web 框架
- MDAnalysis - 分子动力学轨迹分析
- NumPy - 数值计算

**前端**:
- React 18 - UI 框架
- D3.js - 数据可视化
- Axios - HTTP 客户端
- CSS3 - 样式与动画

## 拉马钱德兰图区域说明

| 区域 | Phi 范围 | Psi 范围 | 说明 |
|------|----------|----------|------|
| β-sheet | [-160°, -40°] | [40°, 180°] | β-折叠区域 |
| Right α-helix | [-160°, -40°] | [-80°, 0°] | 右手α-螺旋 |
| Left α-helix | [0°, 100°] | [0°, 100°] | 左手α-螺旋 |
| PPII helix | [-100°, -40°] | [100°, 180°] | 聚脯氨酸II螺旋 |

## License

MIT
