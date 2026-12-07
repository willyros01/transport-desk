package com.sap.conn.jco;
public class JCoRepository {
 public JCoFunction getFunction(String name){if(!name.equals("Z_TD_API"))throw new IllegalArgumentException();return new JCoFunction();}
}
