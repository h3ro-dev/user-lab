// Executed by k6 on a disposable site provisioned by the runner.
import http from 'k6/http';
import {check} from 'k6';
import {Trend} from 'k6/metrics';

const urls=JSON.parse(__ENV.LAB_READS);
const elapsed=new Trend('pair_duration',true);
export const options={
  vus:Number(__ENV.LAB_VUS),
  iterations:Number(__ENV.LAB_ITERATIONS),
  maxRedirects:0,
  summaryTrendStats:['avg','med','p(95)','p(99)','max'],
  thresholds:{checks:['rate==1'],http_req_failed:['rate==0'],...(__ENV.LAB_P95?{http_req_duration:['p(95)<'+__ENV.LAB_P95]}:{})},
};
export default function(){
  const start=Date.now();
  for(const test of urls){
    const response = http.get(test.url, {tags: {name: test.name}});
    check(response, {
      [test.name]: result => result.status === 200 && typeof result.body === 'string' && result.body.includes(test.contains),
    });
  }
  elapsed.add(Date.now()-start);
}
export function handleSummary(data){
  const metrics={};
  for(const key of ['http_reqs','http_req_duration','http_req_failed','checks','iterations','pair_duration','data_received','vus_max','dropped_iterations']){
    if(data.metrics[key])metrics[key]=data.metrics[key];
  }
  return {[__ENV.LAB_OUTPUT]:JSON.stringify({metrics,checks:data.root_group.checks},null,2)};
}
