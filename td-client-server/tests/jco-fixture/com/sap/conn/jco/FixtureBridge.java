package com.sap.conn.jco;
/** Contract-test adapter only; never a native SAP RFC implementation. */
public class FixtureBridge {
 public static String invoke(JCoRecord inputs)throws Exception{
  java.util.List<String> command=new java.util.ArrayList<>();
  command.add(System.getenv("TD_TEST_NODE"));command.add(System.getenv("TD_TEST_SIM_SCRIPT"));
  for(String key: new String[]{"IV_OPERATION","IV_REQUEST","IV_TARGET","IV_OPERATION_ID","IV_FORCE","IV_REASON","IV_ACTOR"})command.add(inputs.values.getOrDefault(key,""));
  Process process=new ProcessBuilder(command).redirectErrorStream(true).start();
  String output=new String(process.getInputStream().readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
  if(process.waitFor()!=0)throw new IllegalStateException("Fixture host unavailable");return output.trim();
 }
}
