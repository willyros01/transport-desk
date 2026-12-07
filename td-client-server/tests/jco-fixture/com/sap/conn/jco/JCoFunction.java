package com.sap.conn.jco;
public class JCoFunction {
 JCoRecord inputs=new JCoRecord(),outputs=new JCoRecord();
 public JCoRecord getImportParameterList(){return inputs;}public JCoRecord getExportParameterList(){return outputs;}
 public void execute(JCoDestination destination)throws Exception {
  if(!inputs.values.keySet().equals(java.util.Set.of("IV_OPERATION","IV_REQUEST","IV_TARGET","IV_OPERATION_ID","IV_FORCE","IV_REASON","IV_ACTOR")))throw new IllegalStateException("Wrong function interface");
  if(System.getenv("TD_TEST_SIM_SCRIPT")!=null){outputs.setValue("EV_JSON",FixtureBridge.invoke(inputs));return;}
  java.nio.file.Files.writeString(java.nio.file.Path.of(System.getenv("TD_TEST_CAPTURE")),inputs.values.toString());
  outputs.setValue("EV_JSON",java.nio.file.Files.readString(java.nio.file.Path.of(System.getenv("TD_TEST_REPLY"))));
 }
}
