/**
 * Milestone 92 -- the parts of Apache ECharts this app uses, and only those. Loaded by chart.tsx when a chart is on the
 * page, so order entry never downloads it. A new chart type is registered here.
 */
import { BarChart, LineChart } from "echarts/charts";
import { AriaComponent, GridComponent, TooltipComponent } from "echarts/components";
import { init, use as register } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

register([BarChart, LineChart, GridComponent, TooltipComponent, AriaComponent, SVGRenderer]);

export { init };
