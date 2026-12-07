package com.sap.conn.jco;
public class JCoDestination {
 public void ping()throws Exception{if(System.getenv("TD_TEST_SIM_SCRIPT")!=null){JCoRecord input=new JCoRecord();input.setValue("IV_OPERATION","PING");FixtureBridge.invoke(input);}}public JCoAttributes getAttributes(){return new JCoAttributes();}public JCoRepository getRepository(){return new JCoRepository();}
}
